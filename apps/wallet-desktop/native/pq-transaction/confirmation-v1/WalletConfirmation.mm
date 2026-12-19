// Ordinary Wallet Main only. This key attests one reviewed confirmation
// envelope. It cannot produce a chain member or issue session permissions.
#include "WalletConfirmation.h"
#include "enrollment/Possession.h"
#include "Proposal.hpp"
#import <LocalAuthentication/LocalAuthentication.h>
#include <atomic>

namespace ynx::wallet::confirmation {
namespace {
enum Fault:int32_t { noKey=2301, existing=2302, keyUnavailable=2303, pinMismatch=2304,
  presenceRequired=2305, unknownOutcome=2306, stateUnavailable=2307 };
std::atomic_bool busy{false},poisoned{false};

struct FreshContext {
  LAContext* context=[LAContext new];
  FreshContext(){
    require(context!=nil,presenceRequired);
    context.interactionNotAllowed=YES;
    context.touchIDAuthenticationAllowableReuseDuration=0;
  }
  ~FreshContext(){[context invalidate];}
};
static NSData* keyTag(){return data("com.ynxweb4.wallet.macos.transfer-approval.v1");}
static NSString* const firstClaim=@"first-enrollment/v1";
static NSMutableDictionary* state(NSString* account,LAContext* context){
  return [@{(__bridge id)kSecClass:(__bridge id)kSecClassGenericPassword,
      (__bridge id)kSecAttrService:@"com.ynxweb4.wallet.macos.transfer-approval-claim.v1",
      (__bridge id)kSecAttrAccount:account,(__bridge id)kSecAttrSynchronizable:@NO,
      (__bridge id)kSecUseDataProtectionKeychain:@YES,(__bridge id)kSecUseAuthenticationContext:context} mutableCopy];
}
static void requireClaim(NSString* account,LAContext* context,bool present){
  auto q=state(account,context);
  q[(__bridge id)kSecReturnAttributes]=@YES;
  q[(__bridge id)kSecMatchLimit]=(__bridge id)kSecMatchLimitOne;
  Held<CFTypeRef> value;
  OSStatus result=SecItemCopyMatching((__bridge CFDictionaryRef)q,&value.value);
  if(result==errSecItemNotFound){require(!present,stateUnavailable);return;}
  require(result==errSecSuccess&&value.value,stateUnavailable);
  require(present,existing);
}
// Append before a non-repeatable operation. A partial failure is never cleared
// or retried. Neither an absent key nor a failed signature authorizes a reset.
static void claim(NSString* account,const string& digest,LAContext* context){
  auto q=state(account,context);
  q[(__bridge id)kSecAttrAccessible]=(__bridge id)kSecAttrAccessibleWhenUnlockedThisDeviceOnly;
  q[(__bridge id)kSecValueData]=data(digest);
  auto result=SecItemAdd((__bridge CFDictionaryRef)q,nullptr);
  require(result!=errSecDuplicateItem,existing);
  require(result==errSecSuccess,stateUnavailable);
  requireClaim(account,context,true);
}
static void lookup(LAContext* context,bool requireAbsent,Held<SecKeyRef>& key){
  NSDictionary* query=@{(__bridge id)kSecClass:(__bridge id)kSecClassKey,
    (__bridge id)kSecAttrApplicationTag:keyTag(),(__bridge id)kSecAttrKeyClass:(__bridge id)kSecAttrKeyClassPrivate,
    (__bridge id)kSecAttrSynchronizable:@NO,(__bridge id)kSecUseDataProtectionKeychain:@YES,
    (__bridge id)kSecUseAuthenticationContext:context,(__bridge id)kSecMatchLimit:(__bridge id)kSecMatchLimitAll,
    (__bridge id)kSecReturnRef:@YES};
  Held<CFTypeRef> results;
  OSStatus status=SecItemCopyMatching((__bridge CFDictionaryRef)query,&results.value);
  if(status==errSecItemNotFound){require(requireAbsent,noKey);return;}
  require(status==errSecSuccess&&results.value,keyUnavailable);
  require(!requireAbsent,existing);
  require(CFGetTypeID(results.value)==CFArrayGetTypeID(),keyUnavailable);
  auto items=static_cast<CFArrayRef>(results.value);
  require(CFArrayGetCount(items)==1,keyUnavailable);
  auto entry=CFArrayGetValueAtIndex(items,0);
  require(entry&&CFGetTypeID(entry)==SecKeyGetTypeID(),keyUnavailable);
  key.value=(SecKeyRef)CFRetain(entry);
}
static string publicPoint(SecKeyRef key,const string& pin){
  Held<CFDictionaryRef> attrs;
  attrs.value=SecKeyCopyAttributes(key);
  require(attrs.value,keyUnavailable);
  NSDictionary* a=(__bridge NSDictionary*)attrs.value;
  require([a[(__bridge id)kSecAttrTokenID] isEqual:(__bridge id)kSecAttrTokenIDSecureEnclave]&&
    [a[(__bridge id)kSecAttrKeyClass] isEqual:(__bridge id)kSecAttrKeyClassPrivate]&&
    [a[(__bridge id)kSecAttrKeyType] isEqual:(__bridge id)kSecAttrKeyTypeECSECPrimeRandom]&&
    [a[(__bridge id)kSecAttrKeySizeInBits] isEqual:@256]&&
    (!a[(__bridge id)kSecAttrApplicationTag]||[a[(__bridge id)kSecAttrApplicationTag] isEqual:keyTag()])&&
    SecKeyIsAlgorithmSupported(key,kSecKeyOperationTypeSign,kSecKeyAlgorithmECDSASignatureMessageX962SHA256),keyUnavailable);
  Held<SecKeyRef> pub;pub.value=SecKeyCopyPublicKey(key);require(pub.value,keyUnavailable);
  Held<CFErrorRef> failure;
  Held<CFDataRef> value;
  value.value=SecKeyCopyExternalRepresentation(pub.value,&failure.value);
  require(value.value&&!failure.value&&CFDataGetLength(value.value)==65&&CFDataGetBytePtr(value.value)[0]==4,keyUnavailable);
  require(pin.empty()||hex(CFDataGetBytePtr(value.value),65)==pin,pinMismatch);
  return bytes((__bridge NSData*)value.value);
}
static string create(Admission& a){
  FreshContext fresh;
  Held<SecKeyRef> missing;
  requireClaim(firstClaim,fresh.context,false);
  lookup(fresh.context,true,missing);
  Held<CFErrorRef> failure;
  Held<SecAccessControlRef> policy;
  policy.value=SecAccessControlCreateWithFlags(nullptr,kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
    kSecAccessControlPrivateKeyUsage|kSecAccessControlUserPresence,&failure.value);
  require(policy.value&&!failure.value,keyUnavailable);
  NSDictionary* parameters=@{
    (__bridge id)kSecAttrKeyType:(__bridge id)kSecAttrKeyTypeECSECPrimeRandom,
    (__bridge id)kSecAttrKeySizeInBits:@256,
    (__bridge id)kSecAttrTokenID:(__bridge id)kSecAttrTokenIDSecureEnclave,
    (__bridge id)kSecUseDataProtectionKeychain:@YES,
    (__bridge id)kSecPrivateKeyAttrs:@{(__bridge id)kSecAttrIsPermanent:@YES,
      (__bridge id)kSecAttrApplicationTag:keyTag(),
      (__bridge id)kSecAttrAccessControl:(__bridge id)policy.value}};
  a.check();
  claim(firstClaim,hash(a.rawPermit),fresh.context);
  a.check();
  Held<SecKeyRef> generated;
  generated.value=SecKeyCreateRandomKey((__bridge CFDictionaryRef)parameters,&failure.value);
  require(generated.value&&!failure.value,unknownOutcome);
  a.check();
  Held<SecKeyRef> selected;lookup(fresh.context,false,selected);
  const auto point=publicPoint(selected.value,"");
  require(point==publicPoint(generated.value,""),unknownOutcome);
  return point;
}
struct Window {
  const Review& review;
  const Clock::time_point begin=Clock::now();
  uint64_t floor=wall();
  const Clock::time_point end=begin+Milliseconds(review.end>floor?review.end-floor:0);
  void check(){
    auto now=wall();
    require(now>=floor&&Clock::now()<end,expired);
    review.active(now);floor=now;
  }
};
static void confirmPresence(LAContext* context,Window& window){
  window.check();
  auto reason=window.review.display();
  context.localizedReason=reason;
  context.interactionNotAllowed=NO;
  NSError* error=nil;
  require([context canEvaluatePolicy:LAPolicyDeviceOwnerAuthentication error:&error]&&!error,presenceRequired);
  const auto done=dispatch_semaphore_create(0);
  __block BOOL confirmed=NO;
  [context evaluatePolicy:LAPolicyDeviceOwnerAuthentication localizedReason:reason
    reply:^(BOOL ok,NSError* cause){confirmed=ok&&!cause;dispatch_semaphore_signal(done);}];
  const auto remaining=std::chrono::duration_cast<std::chrono::nanoseconds>(window.end-Clock::now()).count();
  if(remaining<=0||dispatch_semaphore_wait(done,dispatch_time(DISPATCH_TIME_NOW,remaining))!=0){
    [context invalidate];throw Failure{expired};
  }
  window.check();
  require(confirmed,presenceRequired);
  // The same fresh context must satisfy the enclave ACL without a second,
  // unbounded prompt after the caller's original review window.
  context.interactionNotAllowed=YES;
}
static string sign(Admission& a,const string& op,const string& packet,uint64_t& expiry){
  const Review review=inspect(op,packet,wall());
  expiry=review.end;
  Window window{review};window.check();
  const string message=confirmationMessage(to_string(a.uid),a.digest,op,packet);
  NSString* record=ns("op-"+hash(op));
  FreshContext fresh;
  requireClaim(firstClaim,fresh.context,true);
  requireClaim(record,fresh.context,false);
  Held<SecKeyRef> key;lookup(fresh.context,false,key);
  publicPoint(key.value,a.pin);
  a.check();
  confirmPresence(fresh.context,window);
  a.check();window.check();
  Held<SecKeyRef> current;lookup(fresh.context,false,current);
  publicPoint(current.value,a.pin);
  window.check();
  claim(record,hash(message),fresh.context);
  a.check();window.check();
  Held<CFErrorRef> failure;
  Held<CFDataRef> signature;
  auto input=data(message);
  signature.value=SecKeyCreateSignature(current.value,kSecKeyAlgorithmECDSASignatureMessageX962SHA256,
    (__bridge CFDataRef)input,&failure.value);
  require(signature.value&&!failure.value&&CFDataGetLength(signature.value)>=8&&CFDataGetLength(signature.value)<=72,unknownOutcome);
  Held<SecKeyRef> pub;pub.value=SecKeyCopyPublicKey(current.value);
  require(pub.value&&SecKeyVerifySignature(pub.value,kSecKeyAlgorithmECDSASignatureMessageX962SHA256,
    (__bridge CFDataRef)input,signature.value,&failure.value)&&!failure.value,unknownOutcome);
  a.check();window.check();
  return bytes((__bridge NSData*)signature.value);
}
struct Job {
  Action action;
  string op,packet,result;
  uint64_t expiry=0;
  int32_t fault=0;
  napi_async_work work=nullptr;
  napi_deferred deferred=nullptr;
  void run(){
    Admission a;
    @try {
      try {
        a.open(action);
        if(action==Action::probe){
          // Read only. Never reserve the single use before the user decides.
          FreshContext fresh;
          Held<SecKeyRef> missing;
          requireClaim(firstClaim,fresh.context,false);
          lookup(fresh.context,true,missing);
          result=hash(a.rawPermit);
        }else if(action==Action::create){
          require(packet==hash(a.rawPermit),changed);
          result=create(a);
        }
        else if(action==Action::read){
          FreshContext fresh;
          requireClaim(firstClaim,fresh.context,true);
          Held<SecKeyRef> key;lookup(fresh.context,false,key);result=publicPoint(key.value,a.pin);
        }else result=sign(a,op,packet,expiry);
        a.check();
      }catch(const Failure& error){fault=error.code;}
       catch(...){fault=unknown;}
    }@catch(NSException*){fault=unknown;}
    if(a.finish()){
      poisoned=true;
      if(!fault)fault=cleanup;
    }
    if(fault)result.clear();
  }
};
static void work(napi_env,void* context){
  auto job=static_cast<Job*>(context);
  @autoreleasepool{try{job->run();}catch(...){job->fault=unknown;}}
}
static const char* errorName(int32_t status){
  switch(status){
    case argument:return "WALLET_CONFIRMATION_ARGUMENT";
    case absent:return "WALLET_CONFIRMATION_REGISTRATION_MISSING";
    case identity:return "WALLET_CONFIRMATION_IDENTITY";
    case changed:return "WALLET_CONFIRMATION_CHANGED";
    case expired:return "WALLET_CONFIRMATION_EXPIRED";
    case invalid:return "WALLET_CONFIRMATION_PROPOSAL";
    case noKey:return "WALLET_CONFIRMATION_KEY_MISSING";
    case existing:return "WALLET_CONFIRMATION_CLAIM_EXISTS";
    case keyUnavailable:return "WALLET_CONFIRMATION_ENCLAVE_UNAVAILABLE";
    case pinMismatch:return "WALLET_CONFIRMATION_PIN_MISMATCH";
    case presenceRequired:return "WALLET_CONFIRMATION_USER_PRESENCE_REQUIRED";
    case stateUnavailable:return "WALLET_CONFIRMATION_STATE_UNAVAILABLE";
    case concurrent:return "WALLET_CONFIRMATION_BUSY";
    case cleanup:return "WALLET_CONFIRMATION_CLEANUP_UNKNOWN";
    default:return "WALLET_CONFIRMATION_UNKNOWN";
  }
}
static void reject(napi_env env,napi_deferred deferred,int32_t code){
  napi_value label=nullptr,error=nullptr;
  if(napi_create_string_utf8(env,errorName(code),NAPI_AUTO_LENGTH,&label)==napi_ok&&
      napi_create_error(env,label,label,&error)==napi_ok)napi_reject_deferred(env,deferred,error);
}
static void complete(napi_env env,napi_status status,void* ptr){
  std::unique_ptr<Job> job(static_cast<Job*>(ptr));
  busy=false;
  if(napi_delete_async_work(env,job->work)!=napi_ok){poisoned=true;if(!job->fault)job->fault=cleanup;}
  if(!job->fault&&job->expiry){
    try{if(wall()>=job->expiry)job->fault=expired;}catch(...){job->fault=unknown;}
  }
  napi_value value=nullptr;
  if(!job->fault&&status==napi_ok&&!job->result.empty()&&napi_create_buffer_copy(env,job->result.size(),
      job->result.data(),nullptr,&value)==napi_ok){napi_resolve_deferred(env,job->deferred,value);return;}
  reject(env,job->deferred,job->fault?job->fault:unknown);
}
static string copyBuffer(napi_env env,napi_value value,size_t cap){
  bool isBuffer=false,plain=false,detached=true;
  napi_typedarray_type type{};size_t n=0,off=0;void* ptr=nullptr;napi_value backing=nullptr;
  require(napi_is_buffer(env,value,&isBuffer)==napi_ok&&isBuffer&&
    napi_get_typedarray_info(env,value,&type,&n,&ptr,&backing,&off)==napi_ok&&type==napi_uint8_array&&
    napi_is_arraybuffer(env,backing,&plain)==napi_ok&&plain&&
    napi_is_detached_arraybuffer(env,backing,&detached)==napi_ok&&!detached&&ptr&&n&&n<=cap,argument);
  return string(static_cast<const char*>(ptr),n);
}
static napi_value begin(napi_env env,napi_callback_info info,Action action){
  napi_value promise=nullptr;
  napi_deferred deferred=nullptr;
  if(napi_create_promise(env,&deferred,&promise)!=napi_ok)return nullptr;
  if(!pthread_main_np()||poisoned||busy.exchange(true)){
    reject(env,deferred,poisoned?cleanup:concurrent);return promise;
  }
  int32_t code=unknown;
  try{
    size_t count=3;
    napi_value args[3]{},label=nullptr;
    require(napi_get_cb_info(env,info,&count,args,nullptr,nullptr)==napi_ok&&count==(action==Action::sign?2:action==Action::create?1:0),argument);
    auto job=std::make_unique<Job>();
    job->action=action;job->deferred=deferred;
    if(action==Action::sign){
      job->op=copyBuffer(env,args[0],128);require(operation(job->op),argument);
      job->packet=copyBuffer(env,args[1],originalLimit);
    }else if(action==Action::create){
      job->packet=copyBuffer(env,args[0],64);
      require(digits(job->packet,64),argument);
    }
    require(napi_create_string_utf8(env,"WalletConfirmationV1",NAPI_AUTO_LENGTH,&label)==napi_ok&&
      napi_create_async_work(env,nullptr,label,work,complete,job.get(),&job->work)==napi_ok,unknown);
    if(napi_queue_async_work(env,job->work)!=napi_ok){
      if(napi_delete_async_work(env,job->work)!=napi_ok)poisoned=true;
      throw Failure{unknown};
    }
    job.release();return promise;
  }catch(const Failure& e){code=e.code;}catch(...){}
  busy=false;reject(env,deferred,code);return promise;
}
static napi_value probe(napi_env env,napi_callback_info info){return begin(env,info,Action::probe);}
static napi_value enroll(napi_env env,napi_callback_info info){return begin(env,info,Action::create);}
static napi_value point(napi_env env,napi_callback_info info){return begin(env,info,Action::read);}
static napi_value confirm(napi_env env,napi_callback_info info){return begin(env,info,Action::sign);}
}
}

extern "C" napi_status YNXInstallWalletConfirmationV1(napi_env env,napi_value exports){
  using namespace ynx::wallet::confirmation;
  const napi_property_descriptor entries[]={
    {"originalPQConfirmationProbeV1",nullptr,probe,nullptr,nullptr,nullptr,napi_default,nullptr},
    {"originalPQConfirmationCreateV1",nullptr,enroll,nullptr,nullptr,nullptr,napi_default,nullptr},
    {"originalPQConfirmationPublicV1",nullptr,point,nullptr,nullptr,nullptr,napi_default,nullptr},
    {"originalPQConfirmationSignV1",nullptr,confirm,nullptr,nullptr,nullptr,napi_default,nullptr}};
  const auto status=napi_define_properties(env,exports,sizeof(entries)/sizeof(*entries),entries);
  return status==napi_ok?YNXInstallWalletConfirmationEnrollmentV1(env,exports):status;
}
#include "enrollment/Possession.inc.mm"
