// Included once at the END of WalletConfirmation.mm. Reuse the same worker
// gate, key owner, fresh LA context, poison bit, installer and close handling.
// Never export this method through renderer IPC or a general signing API.
#include "Possession.h"
#include "Protocol.hpp"

namespace ynx::wallet::confirmation::enrollment {
namespace {
NSString* const proofAttempt=@"first-enrollment/possession-claim/v1";
NSString* const proofResult=@"first-enrollment/possession-result/v1";
static string original(NSString* name,LAContext* context){
  auto q=state(name,context);
  q[(__bridge id)kSecReturnData]=@YES;
  q[(__bridge id)kSecMatchLimit]=(__bridge id)kSecMatchLimitOne;
  Held<CFTypeRef> value;
  const auto status=SecItemCopyMatching((__bridge CFDictionaryRef)q,&value.value);
  require(status==errSecSuccess&&value.value&&CFGetTypeID(value.value)==CFDataGetTypeID(),stateUnavailable);
  auto originalBytes=(__bridge NSData*)value.value;
  require(originalBytes.length>0&&originalBytes.length<=256,stateUnavailable);
  return bytes(originalBytes);
}
struct HeldChallenge {
  int fd=-1;
  Node file{};
  string row;
  void open(Admission& a){
    fd=openat(a.dirs[5],challengeName,O_RDONLY|O_CLOEXEC|O_NOFOLLOW|O_NONBLOCK);
    require(fd>=0,absent);
    file=held(fd);row=readRow(fd);
    check(a);
  }
  void check(Admission& a){
    a.check();
    require(unchanged(file,named(a.dirs[5],challengeName))&&unchanged(file,held(fd))&&readRow(fd)==row,changed);
  }
  ~HeldChallenge(){int32_t debt=0;drop(fd,debt);if(debt)poisoned=true;}
};
struct Deadline {
  const Challenge& request;
  const Clock::time_point begin=Clock::now();
  uint64_t floor=wall();
  const Clock::time_point until=begin+Milliseconds(request.end>floor?request.end-floor:0);
  void check(){
    const auto now=wall();
    request.active(now);
    require(now>=floor&&Clock::now()<until,expired);floor=now;
  }
  void prompt(LAContext* context){
    check();
    auto reason=request.reason();
    context.localizedReason=reason;
    context.interactionNotAllowed=NO;
    NSError* error=nil;
    require([context canEvaluatePolicy:LAPolicyDeviceOwnerAuthentication error:&error]&&!error,presenceRequired);
    auto done=dispatch_semaphore_create(0);
    __block BOOL confirmed=NO;
    [context evaluatePolicy:LAPolicyDeviceOwnerAuthentication localizedReason:reason
      reply:^(BOOL ok,NSError* cause){confirmed=ok&&!cause;dispatch_semaphore_signal(done);}];
    const auto remaining=std::chrono::duration_cast<std::chrono::nanoseconds>(until-Clock::now()).count();
    if(remaining<=0||dispatch_semaphore_wait(done,dispatch_time(DISPATCH_TIME_NOW,remaining))!=0){
      [context invalidate];throw Failure{expired};
    }
    context.interactionNotAllowed=YES;
    check();
    require(confirmed,presenceRequired);
  }
};
static void verify(SecKeyRef key,const string& input,const string& sig){
  require(sig.size()>=8&&sig.size()<=72,unknownOutcome);
  Held<SecKeyRef> pub;pub.value=SecKeyCopyPublicKey(key);
  Held<CFErrorRef> failure;
  require(pub.value&&SecKeyVerifySignature(pub.value,kSecKeyAlgorithmECDSASignatureMessageX962SHA256,
    (__bridge CFDataRef)data(input),(__bridge CFDataRef)data(sig),&failure.value)&&!failure.value,unknownOutcome);
}
enum class Step { probe,prove,read };
static string proof(Admission& a,HeldChallenge& heldRow,const string& packet,Step step,const string& expected,uint64_t& expiry){
  const bool readOnly=step==Step::read;
  if(step==Step::prove)checkProbe(heldRow.row,expected);
  const Challenge request(heldRow.row,packet,to_string(a.uid),a.clientHash);
  if(a.pin.empty())require(hash(a.rawPermit)==request.permit,changed);
  else require(readOnly&&a.pin==request.point&&a.digest==request.admission,changed);
  const auto tag=hash(request.message);
  FreshContext fresh;
  auto current=[&](Held<SecKeyRef>& key){
    heldRow.check(a);
    require(original(firstClaim,fresh.context)==request.permit,changed);
    lookup(fresh.context,false,key);
    publicPoint(key.value,request.point);
  };
  auto read=[&]{
    Held<SecKeyRef> key;current(key);
    require(original(proofAttempt,fresh.context)==tag,changed);
    const auto saved=original(proofResult,fresh.context);
    require(saved.size()>=tag.size()+8&&saved.compare(0,tag.size(),tag)==0,unknownOutcome);
    const auto sig=saved.substr(tag.size());
    verify(key.value,request.message,sig);
    heldRow.check(a);
    return sig;
  };
  // Historical reads never open the signing path, even after challenge expiry.
  if(readOnly)return read();
  expiry=request.end;
  Deadline limit{request};limit.check();
  Held<SecKeyRef> before;current(before);
  requireClaim(proofAttempt,fresh.context,false);
  requireClaim(proofResult,fresh.context,false);
  heldRow.check(a);limit.check();
  if(step==Step::probe)return heldRow.row;
  require(step==Step::prove,argument);checkProbe(heldRow.row,expected);
  // Claim BEFORE showing the one-use prompt. Cancellation, interruption and
  // partial persistence are terminal for this first enrollment, not retries.
  claim(proofAttempt,tag,fresh.context);
  require(original(proofAttempt,fresh.context)==tag,changed);
  heldRow.check(a);limit.prompt(fresh.context);
  Held<SecKeyRef> after;current(after);
  require(original(proofAttempt,fresh.context)==tag,changed);
  requireClaim(proofResult,fresh.context,false);
  heldRow.check(a);limit.check();
  Held<CFDataRef> result;
  Held<CFErrorRef> error;
  result.value=SecKeyCreateSignature(after.value,kSecKeyAlgorithmECDSASignatureMessageX962SHA256,
       (__bridge CFDataRef)data(request.message),&error.value);
  require(result.value&&!error.value,unknownOutcome);
  const auto sig=bytes((__bridge NSData*)result.value);
  verify(after.value,request.message,sig);
  heldRow.check(a);limit.check();
  claim(proofResult,tag+sig,fresh.context);
  require(read()==sig,unknownOutcome);limit.check();
  return sig;
}
struct ProofWork {
  std::unique_ptr<Job> output=std::make_unique<Job>();
  Step step;
  string expected;
  void run(){
    Admission a;HeldChallenge h;
    auto& job=*output;
    @try {
      try{
        // Proving requires the initial permit and the absence of admission.
        a.open(step==Step::read?Action::read:Action::probe);
        h.open(a);
        job.result=proof(a,h,job.packet,step,expected,job.expiry);
        h.check(a);
      }catch(const Failure& e){job.fault=e.code;}catch(...){job.fault=unknown;}
    }@catch(NSException*){job.fault=unknown;}
    int32_t debt=0;drop(h.fd,debt);
    if(a.finish()||debt){poisoned=true;if(!job.fault)job.fault=cleanup;}
    if(job.fault)job.result.clear();
  }
};
static void execute(napi_env,void* ptr){
  auto job=static_cast<ProofWork*>(ptr);
  @autoreleasepool{try{job->run();}catch(...){job->output->fault=unknown;}}
}
static void finishProof(napi_env env,napi_status status,void* ptr){
  std::unique_ptr<ProofWork> job(static_cast<ProofWork*>(ptr));
  complete(env,status,job->output.release());
}
static napi_value schedule(napi_env env,napi_callback_info info,Step step){
  napi_deferred deferred=nullptr;napi_value promise=nullptr;
  if(napi_create_promise(env,&deferred,&promise)!=napi_ok)return nullptr;
  if(!pthread_main_np()||poisoned||busy.exchange(true)){
    reject(env,deferred,poisoned?cleanup:concurrent);return promise;
  }
  int32_t code=unknown;
  try{
    size_t count=3;napi_value args[3]{},label=nullptr;
    require(napi_get_cb_info(env,info,&count,args,nullptr,nullptr)==napi_ok&&count==(step==Step::prove?2:1),argument);
    auto work=std::make_unique<ProofWork>();
    work->step=step;
    if(step==Step::prove){
      work->expected=copyBuffer(env,args[1],64);
      require(digest(work->expected),argument);
    }
    auto& job=*work->output;job.deferred=deferred;
    job.packet=copyBuffer(env,args[0],reviewLimit);
    require(napi_create_string_utf8(env,"WalletConfirmationPossessionV1",NAPI_AUTO_LENGTH,&label)==napi_ok&&
      napi_create_async_work(env,nullptr,label,execute,finishProof,work.get(),&job.work)==napi_ok,unknown);
    if(napi_queue_async_work(env,job.work)!=napi_ok){
      if(napi_delete_async_work(env,job.work)!=napi_ok)poisoned=true;
      throw Failure{unknown};
    }
    work.release();return promise;
  }catch(const Failure& e){code=e.code;}catch(...){}
  busy=false;reject(env,deferred,code);return promise;
}
static napi_value enrollmentProbe(napi_env env,napi_callback_info info){return schedule(env,info,Step::probe);}
static napi_value prove(napi_env env,napi_callback_info info){return schedule(env,info,Step::prove);}
static napi_value proofRead(napi_env env,napi_callback_info info){return schedule(env,info,Step::read);}
}
}
extern "C" napi_status YNXInstallWalletConfirmationEnrollmentV1(napi_env env,napi_value exports){
  using namespace ynx::wallet::confirmation::enrollment;
  const napi_property_descriptor methods[]={
    {"originalPQConfirmationEnrollmentProbeV1",nullptr,enrollmentProbe,nullptr,nullptr,nullptr,napi_default,nullptr},
    {"originalPQConfirmationProveV1",nullptr,prove,nullptr,nullptr,nullptr,napi_default,nullptr},
    {"originalPQConfirmationProofReadV1",nullptr,proofRead,nullptr,nullptr,nullptr,napi_default,nullptr}};
  return napi_define_properties(env,exports,sizeof(methods)/sizeof(*methods),methods);
}
