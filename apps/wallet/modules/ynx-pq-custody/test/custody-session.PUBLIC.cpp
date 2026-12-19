// PUBLIC control producers ONLY. Not part of module CMake/pod production files.
// These strong test symbols exercise actual bridge code, never real keys/Auth.
#include "CustodySession.h"
#include "SignedOriginalCurrent.h"
#include "SerialCustodyWorker.h"
#include "CustodyABI.h"
#include "RuntimeBinding.h"
#include <cassert>
#include <cstring>
#include <future>
#include <iostream>
#include <map>
#include <new>
#include <functional>
#include <set>
using namespace ynx::mobilepq;
struct YNXMobilePQCapture {bool closed=false;std::atomic<bool> revoked{false};};
struct YNXMobilePQLoan {};
namespace {
struct Config {
 int capture=0,current=0,borrow=0,releaseLoan=0,open=0,sign=0,save=0,begin=0,dispatch=0,query=0,restore=0,close=0;
 int captures=0,picks=0,borrows=0,opens=0,signs=0,saves=0,begins=0,dispatches=0,queries=0,restores=0,releases=0;
 int signedCurrent=0;
 int expectedCredential=43,failPhase=0,failCurrentAt=0,currentCalls=0,originalReads=0;
 bool selected=true,occupied=false,retainPartial=false,submitPreviouslyEntered=true,closeCompleted=true;
 int bindingFailure=0,liveCaptures=0,liveLoans=0,signBegin=0,signBegins=0;
 int cancelRequests=0,osCopies=0;
 int reads=0;
 int queryCopyError=0,projectionError=0,osReadError=0;
 bool missingResponse=false,interruptCopy=false;
 bool readMember=false,mismatchNetwork=false;
 std::function<void()> duringRead;
 bool durableSignEntered=false;uint32_t coldFlags=7;
 bool osAvailable=false;uint32_t osPhase=2;
 uint32_t cleanup=2;size_t memberLength=60000;
 std::function<void()> onSign,onBorrow,onSignAdmission,onCurrent;
} f;
const uint8_t binding[]={1,2},message[]={3,4},policy[]={5,6},version[]={'1'},height[]={'9'},backup[]={8};
uint8_t credential[43];std::map<uint64_t,bool> owners;std::set<uint64_t> signedOwners;uint64_t nextOwner=1;
YNXMobilePQSpan s(const uint8_t* b,size_t n){return {b,n};}
void reset(){assert(owners.empty()&&f.liveCaptures==0&&f.liveLoans==0);f=Config{};memset(credential,'x',43);}
template<class F>void control(const char* name,F run){reset();run();assert(owners.empty()&&f.liveCaptures==0&&f.liveLoans==0);std::cout<<"PASS "<<name<<"\n";}
}
extern "C" {
int32_t ynx_auth_mobile_pq_capture_v1(const uint8_t*,size_t,uint32_t,YNXMobilePQCapture**out){f.captures++;if(!f.capture||f.retainPartial){*out=new YNXMobilePQCapture;f.liveCaptures++;}return f.capture;}
int32_t ynx_auth_mobile_pq_current_v1(YNXMobilePQCapture*c,uint32_t phase){f.currentCalls++;
 if(phase==YNX_MOBILE_PQ_CURRENT_SIGNED_ORIGINAL){
  assert(f.signs==1&&f.saves==1&&!f.save&&!f.sign&&f.cleanup==2&&f.begins==0);
  ++f.signedCurrent;
 }
 if(f.onCurrent)f.onCurrent();return (c->revoked.load()&&phase!=YNX_MOBILE_PQ_CURRENT_QUERY)||f.failPhase==int(phase)||f.failCurrentAt==f.currentCalls?91:f.current;}
int32_t ynx_auth_mobile_pq_inputs_v1(YNXMobilePQCapture*,YNXMobilePQInputs*out){out->binding=s(binding,2);out->message=s(message,2);out->policy=s(policy,2);out->key_version=s(version,1);out->execution_height=s(height,1);out->native_chain_id=6423;return 0;}
int32_t ynx_auth_mobile_pq_read_original_state_v1(YNXMobilePQCapture*,uint32_t*out){*out=f.submitPreviouslyEntered?f.coldFlags:0;return 0;}
int32_t ynx_auth_mobile_pq_copy_os_outcome_v1(YNXMobilePQCapture*,YNXMobilePQOSOutcome*out){f.osCopies++;if(f.queries&&f.osReadError)return f.osReadError;if(f.osAvailable){out->available=1;out->action=2;out->phase=f.osPhase;out->effect_possible=1;out->first_present=1;out->first_code=0;}return 0;}
int32_t ynx_auth_mobile_pq_borrow_backup43_v1(YNXMobilePQCapture*,YNXMobilePQLoan**out,YNXMobilePQSpan*b,YNXMobilePQSpan*c){f.borrows++;*out=new YNXMobilePQLoan;f.liveLoans++;*b=s(backup,1);*c=s(credential,f.expectedCredential);if(f.onBorrow)f.onBorrow();return f.borrow;}
int32_t ynx_auth_mobile_pq_release_loan_v1(YNXMobilePQLoan*l){if(f.releaseLoan)return f.releaseLoan;delete l;f.liveLoans--;return 0;}
int32_t ynx_auth_mobile_pq_begin_sign_once_v1(YNXMobilePQCapture*,uint64_t id){assert(owners.count(id));f.signBegins++;if(f.durableSignEntered)return 97;f.durableSignEntered=true;if(f.onSignAdmission)f.onSignAdmission();return f.signBegin;}
int32_t ynx_auth_mobile_pq_retain_original_sign_outcome_v1(YNXMobilePQCapture*,uint64_t id){assert(owners.count(id));f.saves++;if((!signedOwners.count(id)||f.cleanup==1)&&!owners[id])return 99;if(f.cleanup==3)return 99;return f.save;}
int32_t ynx_auth_mobile_pq_retain_signed_v1(YNXMobilePQCapture*,const uint8_t*b,size_t n){f.saves++;assert(n==f.memberLength&&b[0]==17);return f.save;}
int32_t ynx_auth_mobile_pq_begin_submit_once_v1(YNXMobilePQCapture*){f.begins++;return f.begin;}
int32_t ynx_auth_mobile_pq_dispatch_once_v1(YNXMobilePQCapture*){f.dispatches++;return f.dispatch;}
int32_t ynx_auth_mobile_pq_query_original_v1(YNXMobilePQCapture*){f.queries++;return f.query;}
int32_t ynx_auth_mobile_pq_cancel_v1(YNXMobilePQCapture*){return 0;}
int32_t ynx_auth_mobile_pq_request_cancel_v1(YNXMobilePQCapture*c){f.cancelRequests++;c->revoked.store(true);return 0;}
int32_t ynx_auth_mobile_pq_restore_registered_empty_once_v1(YNXMobilePQCapture*,uint64_t id){assert(owners.count(id));f.restores++;return f.occupied?92:f.restore;}
int32_t ynx_auth_mobile_pq_copy_public_v1(YNXMobilePQCapture*,uint32_t kind,uint8_t*b,size_t cap,size_t*n,uint32_t*selected){assert(cap>=2);
 if(kind==2){
  if(f.interruptCopy)throw std::bad_alloc();
  if(f.queryCopyError)return f.queryCopyError;
  if(f.missingResponse){*n=0;*selected=0;return 0;}
 }
 b[0]=uint8_t(kind);b[1]=255;*n=2;*selected=1;return 0;}
int32_t ynx_auth_mobile_pq_copy_projection_v1(YNXMobilePQCapture*,YNXMobilePQProjection*p){if(f.queries&&f.projectionError)return f.projectionError;memset(p->account,1,20);memset(p->network_id,2,32);memset(p->request_digest,3,32);p->transaction_hash_present=f.saves?1:0;if(p->transaction_hash_present)memset(p->transaction_hash,4,32);
 if(f.readMember){
  const uint8_t hash[]={120,113,136,255,165,204,164,130,18,237,41,30,98,203,3,225,28,31,130,121,223,7,254,177,210,176,224,46,14,74,169,228};
  memcpy(p->transaction_hash,hash,32);
 }
 return 0;}
int32_t ynx_auth_mobile_pq_retire_v1(YNXMobilePQCapture*){return 0;}
int32_t ynx_auth_mobile_pq_close_v1(YNXMobilePQCapture*c){if(f.closeCompleted)c->closed=true;return f.close;}
int32_t ynx_auth_mobile_pq_release_closed_v1(YNXMobilePQCapture*c){if(!c->closed)return 93;delete c;f.liveCaptures--;return 0;}
int32_t ynx_auth_pq_native_open_v1(const uint8_t*,size_t,const uint8_t*c,size_t n,const uint8_t*,size_t,uint32_t purpose,uint64_t*out){assert(n==43&&c==credential&&purpose==1&&*out==0);f.opens++;if(f.open)return f.open;*out=nextOwner++;owners[*out]=false;return 0;}
int32_t ynx_auth_pq_native_current_v1(uint64_t id){assert(owners.count(id));return 0;}
int32_t ynx_auth_pq_native_assert_binding_v1(uint64_t id,const uint8_t*b,size_t n){assert(owners.count(id)&&b==binding&&n==2);return f.bindingFailure;}
int32_t ynx_auth_pq_native_closed_witness_v1(uint64_t id,uint32_t*out){assert(owners.count(id));*out=owners[id]?1:0;return 0;}
int32_t ynx_auth_pq_native_transaction_once_v1(uint64_t id,const uint8_t*m,size_t n,const uint8_t*p,size_t pn,uint64_t chain,const uint8_t*,size_t,const uint8_t*,size_t){assert(owners.count(id)&&m==message&&n==2&&p==policy&&pn==2&&chain==6423);signedOwners.insert(id);f.signs++;if(f.onSign)f.onSign();return f.sign;}
int32_t ynx_auth_pq_native_copy_outcome_v1(uint64_t id,uint8_t*b,size_t cap,size_t*n,int32_t*status,uint32_t*cleanup,uint32_t*selected){assert(owners.count(id)&&cap==98304);bool entered=signedOwners.count(id);*selected=entered&&f.selected?1:0;*status=entered?f.sign:-1;*cleanup=entered?f.cleanup:0;*n=*selected&&*status==0&&*cleanup==2?f.memberLength:0;if(*n<=cap)memset(b,17,*n);return 0;}
int32_t ynx_auth_pq_native_retire_v1(uint64_t id){assert(owners.count(id));return 0;}
int32_t ynx_auth_pq_native_close_v1(uint64_t id){assert(owners.count(id));owners[id]=true;return f.sign;}
int32_t ynx_auth_pq_native_release_closed_v1(uint64_t id){assert(owners.at(id));owners.erase(id);signedOwners.erase(id);f.releases++;return 0;}
}
#if defined(__ANDROID__)
#include "AndroidOriginalV2.h"
#include "platform-digest.PUBLIC.hpp"
#include "AndroidOriginalSubmit.h"
// Host dispatch controls only. Never provide a successful signer or approval.
extern "C" int32_t ynx_auth_mobile_pq_review_submit_v1(YNXMobilePQCapture*){std::abort();}
int32_t ynx::mobilepq::original::signOriginalV2(YNXMobilePQCapture*,uint64_t){std::abort();}
// PUBLIC already-retained bytes only. No signing implementation.
static size_t recoveredLength=0;
static bool stableRetainedSubmission=false;
int32_t ynx::mobilepq::original::readOriginalV2(YNXMobilePQCapture*,Buffer& bytes,bool& allowRetained,gateway::Destination& d,Buffer& operation){
 ++f.originalReads;
 if(f.readMember){
  std::string net;for(int n=0;n<32;n++)net+=f.mismatchNetwork?"03":"02";
  d={"test.invalid",std::string(64,'e'),net,"6423"};
 }
 allowRetained=stableRetainedSubmission;
 if(!recoveredLength)return 11;
 operation={'O','P'};bytes.assign(recoveredLength,42);return 0;
}
bool ynx::mobilepq::gateway::lookup(const Destination& d,const Bytes& member,const std::function<bool()>& current)noexcept{
 assert(d.host=="test.invalid"&&member==Bytes(5,42)&&current());
 ++f.reads;if(f.duringRead)f.duringRead();
 return true;
}
extern "C" int32_t ynx_auth_mobile_pq_capture_selected_v1(uint32_t mode,YNXMobilePQCapture**out){
 assert(mode==YNX_MOBILE_PQ_ORIGINAL_QUERY&&out&&!*out);++f.picks;
 if(f.retainPartial){*out=new YNXMobilePQCapture;f.liveCaptures++;}
 return f.capture;
}
int32_t ynx::mobilepq::android_selection::captureTransfer(const TransferIntent& request,YNXMobilePQCapture**out){
 assert(request.valid()&&out&&!*out);++f.picks;
 *out=new YNXMobilePQCapture;f.liveCaptures++;
 return 8102; // not supplied, no successful approval in this test
}
int main(){
 control("Android mode 1 requires all displayed fields and retains failed picker",[]{
  android_selection::TransferIntent intent{"0x"+std::string(40,'1'),"0x"+std::string(40,'2'),"1","1","6423"};
  CustodySession old(1),bad(1),other(3);
  assert(!old.prepare("PUBLIC")&&!other.prepareSelectedTransfer(intent));
  intent.fee="3";assert(!bad.prepareSelectedTransfer(intent));
  assert(!f.captures&&!f.picks&&old.close()&&other.close()&&bad.close());
  intent.fee="1";
  SerialCustodyWorker worker;std::promise<void> done;auto end=done.get_future();
  worker.enqueue([&]{
   auto x=worker.prepareSelectedTransfer(intent);
   assert(x->copyProjection().firstCause.code==8102&&f.liveCaptures==1);
   assert(!x->signOnce()&&!x->submitSignedOnce()&&x->close());
   done.set_value();
  });end.get();assert(worker.shutdown());
  assert(f.picks==1&&!f.captures&&!f.borrows&&!f.signs&&!f.dispatches);
 });
 control("missing registration keeps original failure without reference fallback",[]{
  f.capture=81;CustodySession x(3);assert(!x.prepareSelectedOriginalQuery());
  assert(!x.prepare("PUBLIC")&&!x.queryOriginal()&&x.copyProjection().firstCause.code==81);
  assert(f.picks==1&&!f.captures&&!f.queries&&x.close());
 });
 control("wrong mode never enters picker",[]{
  for(auto mode:{1u,2u}){CustodySession x(mode);assert(!x.prepareSelectedOriginalQuery()&&x.close());}
  assert(!f.picks&&!f.captures);
 });
 control("partial picker failure stays owned through failed and confirmed close",[]{
  SerialCustodyWorker worker;f.capture=82;f.retainPartial=true;f.closeCompleted=false;
  std::promise<void> done;auto end=done.get_future();
  worker.enqueue([&]{
   auto x=worker.prepareSelectedOriginalQuery();
   assert(x->copyProjection().firstCause.code==82&&!x->queryOriginal()&&!x->close());
   assert(!x->released()&&f.liveCaptures==1);done.set_value();
  });end.get();f.closeCompleted=true;assert(worker.shutdown());
  assert(f.picks==1&&!f.captures&&!f.queries);
 });
 control("picker mode 3 retains unknown with no approval, V1 fallback or send",[]{
  f.retainPartial=true;f.coldFlags=1;
  CustodySession x(3);assert(x.prepareSelectedOriginalQuery());assert(!x.queryOriginal());
  auto out=x.copyProjection();assert(out.state=="signing-unknown"&&!out.memberRetained);
  assert(!x.signOnce()&&!x.submitSignedOnce()&&!x.restoreRegisteredEmptyOnce());
  assert(f.picks==1&&!f.captures&&!f.dispatches&&!f.borrows&&!f.queries&&!f.restores&&x.close());
 });
 for(auto flags:{1u,3u,7u})control("cold V2 read failure survives revocation before return",[&]{
  f.retainPartial=true;f.coldFlags=flags;f.saves=flags==1u?0:1;
  CustodySession x(3);assert(x.prepareSelectedOriginalQuery());
  f.failCurrentAt=f.currentCalls+2;
  assert(!x.queryOriginal()&&f.currentCalls==f.failCurrentAt);
  auto out=x.copyProjection();
  assert(out.firstCause.present&&out.firstCause.code==11);
  assert(out.state==(flags==7u?"submission-unknown":"signing-unknown"));
  assert(out.queryEntered&&!out.querySelected&&!out.memberRetained&&!out.operationDigestAvailable);
  assert(!x.queryOriginal()&&f.originalReads==1&&!f.queries&&!f.reads&&!f.signs&&!f.dispatches&&!f.borrows&&x.close());
 });
 for(bool legacy:{false,true})control("a usable original still requires post-read current authorization",[&]{
  f.retainPartial=true;f.coldFlags=legacy?7u:1u;f.saves=legacy?1:0;
  stableRetainedSubmission=legacy;recoveredLength=legacy?0:5;
  CustodySession x(3);assert(x.prepareSelectedOriginalQuery());
  f.failCurrentAt=f.currentCalls+2;
  assert(!x.queryOriginal()&&f.currentCalls==f.failCurrentAt);
  auto out=x.copyProjection();
  assert(out.firstCause.present&&out.firstCause.code==91);
  assert(out.queryEntered&&!out.querySelected&&!out.memberRetained&&!out.operationDigestAvailable);
  assert(!x.queryOriginal()&&f.originalReads==1&&!f.queries&&!f.reads&&!f.signs&&!f.dispatches&&!f.borrows&&x.close());
  stableRetainedSubmission=false;recoveredLength=0;
 });
 control("submitted cold operation never falls through after a changed V2 original",[]{
  f.retainPartial=true;f.coldFlags=7;f.saves=1;
  CustodySession x(3);assert(x.prepareSelectedOriginalQuery()&&!x.queryOriginal());
  auto out=x.copyProjection();assert(out.state=="submission-unknown"&&!out.memberRetained);
  assert(out.firstCause.present&&out.firstCause.code==11);
  assert(!x.queryOriginal()&&!f.queries&&!f.signs&&!f.dispatches&&!f.borrows&&x.close());
 });
 for(int option=0;option<6;option++)control("submitted V2 lookup fences picker, chain, cancellation and revocation without replay",[&]{
  f.retainPartial=true;f.coldFlags=7;f.saves=1;f.readMember=true;f.mismatchNetwork=option==1;
  recoveredLength=5;
  CustodySession x(3);
  assert(option==2?x.prepare("PUBLIC"):x.prepareSelectedOriginalQuery());
  assert(!x.checkSubmittedNetwork()&&x.queryOriginal()&&!f.reads);
  const std::array<uint8_t,32> expected={196,186,6,198,20,156,71,201,68,171,107,254,130,123,69,157,231,90,213,84,78,51,210,160,240,89,222,211,119,157,216,75};
  const auto copy=x.copyProjection();
  assert(copy.operationDigestAvailable&&copy.operationDigest==expected);
  if(option==3)x.requestCancel();
  if(option==4)f.duringRead=[&]{x.requestCancel();};
  if(option==5)f.duringRead=[] {f.failPhase=YNX_MOBILE_PQ_CURRENT_QUERY;};
  assert(x.checkSubmittedNetwork()==(option==0));
  assert(!x.checkSubmittedNetwork()&&f.reads==(option==0||option>=4?1:0));
  assert(!f.signs&&!f.dispatches&&!f.borrows&&x.copyProjection().state=="submission-unknown");
  f.failPhase=0;recoveredLength=0;assert(x.close());
 });
 for(int option=0;option<6;option++)control("failed cold observation cannot succeed on a repeated query or admit remote lookup",[&]{
  f.retainPartial=true;f.coldFlags=7;f.saves=1;f.readMember=true;recoveredLength=5;
  CustodySession x(3);assert(x.prepareSelectedOriginalQuery());
  if(option==0)f.query=85;
  if(option==1)f.projectionError=86;
  if(option==2)f.osReadError=87;
  if(option==3)f.interruptCopy=true;
  if(option==4)f.onCurrent=[] {if(f.queries)f.current=91;};
  if(option==5){f.query=85;f.queryCopyError=88;}
  bool first=false,interrupted=false;
  try{first=x.queryOriginal();}catch(const std::bad_alloc&){interrupted=true;}
  f.onCurrent=nullptr;f.current=0; // a later successful current() cannot repair the read
  bool repeat=x.queryOriginal(),network=x.checkSubmittedNetwork();
  auto out=x.copyOriginalPublicOutcome();
  assert(interrupted==(option==3)&&!first&&!repeat&&!network);
  assert(out.queryEntered&&out.memberRetained&&out.operationDigestAvailable&&out.state=="submission-unknown");
  assert(out.querySelected==(option!=3&&option!=5));
  if(out.querySelected)assert(out.query==std::vector<uint8_t>({2,255}));
  constexpr int firstCodes[]={85,86,87,7005,91,85};
  assert(out.firstCause.present&&out.firstCause.code==firstCodes[option]);
  assert(f.queries==1&&!f.reads&&!f.signs&&!f.dispatches&&!f.borrows&&x.close());
  recoveredLength=0;
 });
 control("cold legacy submission with no receipt remains a successful local UNKNOWN read",[]{
  f.retainPartial=true;f.coldFlags=7;f.saves=1;stableRetainedSubmission=true;f.missingResponse=true;
  CustodySession x(3);assert(x.prepareSelectedOriginalQuery()&&x.queryOriginal());
  auto out=x.copyProjection();
  assert(!out.querySelected&&!out.memberRetained&&!out.operationDigestAvailable&&out.state=="submission-unknown");
  assert(x.queryOriginal()&&!x.checkSubmittedNetwork()&&f.queries==1&&!f.reads&&!f.signs&&!f.dispatches&&!f.borrows&&x.close());
  stableRetainedSubmission=false;
 });
 control("stable submitted legacy original still allows one retained reply read",[]{
  f.retainPartial=true;f.coldFlags=7;f.saves=1;stableRetainedSubmission=true;
  CustodySession x(3);assert(x.prepareSelectedOriginalQuery()&&x.queryOriginal());
  assert(x.queryOriginal()&&f.queries==1&&!f.signs&&!f.dispatches&&!f.borrows&&x.close());
  stableRetainedSubmission=false;
 });
 control("cold V2 result recovers hash before outer ACK, with no sign, send or replay after revocation",[]{
  f.retainPartial=true;f.coldFlags=1;recoveredLength=98304;
  CustodySession x(3);assert(x.prepareSelectedOriginalQuery()&&x.queryOriginal());
  auto out=x.copyProjection();assert(out.member.empty()&&out.memberRetained&&out.storageConfirmed);
  assert(out.state=="signed-unsubmitted"&&out.projection.transaction_hash_present);
  const uint8_t expected[]={246,35,87,203,103,115,5,138,161,111,7,62,42,214,154,122,34,183,81,8,35,207,81,189,143,131,64,129,120,249,6,207};
  assert(!std::memcmp(out.projection.transaction_hash,expected,32));
  f.failPhase=YNX_MOBILE_PQ_CURRENT_QUERY;
  assert(!x.queryOriginal()&&x.copyProjection().firstCause.code==91);
  assert(!f.queries&&!f.signs&&!f.dispatches&&!f.borrows&&x.close());
  recoveredLength=0;
 });
 control("a mismatched previously projected hash cannot be replaced by a retained result",[]{
  f.retainPartial=true;f.coldFlags=3;f.saves=1;recoveredLength=3;
  CustodySession x(3);assert(x.prepareSelectedOriginalQuery()&&!x.queryOriginal());
  auto out=x.copyProjection();assert(out.projection.transaction_hash[0]==4&&!out.memberRetained);
  assert(!f.dispatches&&!f.signs&&!f.borrows&&x.close());recoveredLength=0;
 });
 control("app retirement disallows a new picker",[]{
  SerialCustodyWorker worker;worker.requestRetire();std::promise<bool> result;auto done=result.get_future();
  worker.enqueue([&]{try{worker.prepareSelectedOriginalQuery();result.set_value(false);}catch(...){result.set_value(true);}});
  assert(done.get()&&worker.shutdown()&&!f.picks);
 });
}
#else
int main(){
 control("prepare captures only original reference; no private borrow",[]{CustodySession x(1);assert(x.prepare("PUBLIC-reference"));assert(f.captures==1&&f.borrows==0);assert(x.copyOriginalPublicOutcome().review[0]==0);assert(x.close());});
 control("partial capture error is owned and drainable",[]{f.capture=81;f.retainPartial=true;CustodySession x(1);assert(!x.prepare("PUBLIC"));assert(x.copyOriginalPublicOutcome().firstCause.code==81);assert(x.close());});
 control("exact43 bound refuses before native open",[]{f.expectedCredential=42;CustodySession x(1);assert(x.prepare("PUBLIC"));assert(!x.signOnce());assert(f.opens==0&&f.signs==0);assert(x.close());});
 control("partial loan error closes loan without opening keys",[]{f.borrow=82;CustodySession x(1);assert(x.prepare("PUBLIC"));assert(!x.signOnce());assert(f.opens==0);assert(x.close());});
 control("loan cleanup debt blocks signing and retains resources",[]{f.releaseLoan=83;CustodySession x(1);assert(x.prepare("PUBLIC"));assert(!x.signOnce());assert(f.signs==0);assert(!x.close());assert(owners.empty());f.releaseLoan=0;assert(x.close());assert(x.copyOriginalPublicOutcome().cleanupCause.code==83);});
 control("sign once copies original bytes then ACK before late current",[]{CustodySession x(1);assert(x.prepare("PUBLIC"));assert(x.signOnce());auto out=x.copyOriginalPublicOutcome();assert(out.member.size()==60000&&out.storageConfirmed&&out.state=="signed-unsubmitted");assert(!x.signOnce());assert(f.signs==1&&f.dispatches==0);assert(x.close());assert(x.copyOriginalPublicOutcome().member==out.member);});
 control("sign error retains original outcome and first cause after close",[]{f.sign=84;CustodySession x(1);assert(x.prepare("PUBLIC"));assert(!x.signOnce());assert(x.copyOriginalPublicOutcome().primitiveStatus==84);assert(x.close());assert(x.copyOriginalPublicOutcome().firstCause.code==84);});
 control("storage lost ACK blocks close; local same-original flush never re-signs",[]{f.save=85;CustodySession x(1);assert(x.prepare("PUBLIC"));assert(!x.signOnce());assert(!x.submitSignedOnce());assert(f.signs==1&&f.dispatches==0);assert(x.copyOriginalPublicOutcome().firstCause.code==85);assert(!x.close());assert(!x.released());f.save=0;assert(x.saveOriginal());assert(x.close());assert(f.signs==1&&f.dispatches==0);assert(x.copyOriginalPublicOutcome().firstCause.code==85);});
 control("broadcast permission is independent from successful signing",[]{CustodySession x(1);assert(x.prepare("PUBLIC"));assert(x.signOnce());f.failPhase=3;assert(!x.submitSignedOnce());assert(f.begins==0&&f.dispatches==0);assert(x.close());});
 control("lost begin ACK forbids resend; original query still works",[]{CustodySession x(1);assert(x.prepare("PUBLIC"));assert(x.signOnce());f.begin=86;assert(!x.submitSignedOnce());assert(!x.submitSignedOnce());assert(f.begins==1&&f.dispatches==0);assert(x.queryOriginal());assert(f.queries==1);assert(x.close());});
 control("dispatch once keeps UNKNOWN and public response on lost reply",[]{CustodySession x(1);assert(x.prepare("PUBLIC"));assert(x.signOnce());f.dispatch=87;assert(!x.submitSignedOnce());auto out=x.copyOriginalPublicOutcome();assert(out.state=="submission-unknown"&&out.submissionSelected&&out.submission[0]==1);assert(!x.submitSignedOnce());assert(f.dispatches==1);assert(x.queryOriginal());auto q=x.copyOriginalPublicOutcome();assert(q.submission==out.submission&&q.query[0]==2);assert(x.queryOriginal());assert(f.queries==1);assert(x.close());});
 control("query rejects signed but unsubmitted originals",[]{CustodySession x(1);assert(x.prepare("PUBLIC"));assert(x.signOnce());assert(!x.queryOriginal());assert(f.queries==0);assert(x.close());});
 control("cancel keeps same original UNKNOWN query; no new effects",[]{CustodySession x(1);assert(x.prepare("PUBLIC"));assert(x.signOnce());assert(x.submitSignedOnce());assert(x.cancel());assert(!x.submitSignedOnce());assert(x.queryOriginal());assert(x.copyOriginalPublicOutcome().cancelled);assert(x.close());});
 control("registered restore uses ordinary purpose and refuses occupied slot",[]{f.occupied=true;CustodySession x(2);assert(x.prepare("PUBLIC-restore"));assert(!x.restoreRegisteredEmptyOnce());assert(f.opens==1&&f.signs==0&&f.restores==1);assert(!x.restoreRegisteredEmptyOnce());assert(x.close());});
 control("registered EMPTY CAS restore is once and never signs",[]{CustodySession x(2);assert(x.prepare("PUBLIC-restore"));assert(x.restoreRegisteredEmptyOnce());assert(x.copyOriginalPublicOutcome().state=="registered-slot-restored");assert(!x.restoreRegisteredEmptyOnce());assert(f.restores==1&&f.signs==0&&f.dispatches==0);assert(x.close());});
 control("ordinary owner ID without exact binding refuses restore",[]{f.bindingFailure=94;CustodySession x(2);assert(x.prepare("PUBLIC"));assert(!x.restoreRegisteredEmptyOnce());assert(f.restores==0);assert(x.copyOriginalPublicOutcome().firstCause.code==94);assert(x.close());});
 control("sticky capture close failure still releases actually closed owner",[]{f.close=95;CustodySession x(1);assert(x.prepare("PUBLIC"));assert(x.close());assert(x.released());assert(x.copyOriginalPublicOutcome().cleanupCause.code==95);assert(x.close());});
 control("unclosed capture retains same debt until true release gate",[]{f.close=96;f.closeCompleted=false;CustodySession x(1);assert(x.prepare("PUBLIC"));assert(!x.close());assert(!x.released()&&f.liveCaptures==1);f.closeCompleted=true;assert(x.close());assert(x.copyOriginalPublicOutcome().cleanupCause.code==96);});
 control("Renderer projection never contains member or response bytes",[]{CustodySession x(1);assert(x.prepare("PUBLIC"));assert(x.signOnce());assert(x.submitSignedOnce());assert(x.queryOriginal());auto p=x.copyProjection();assert(p.member.empty()&&p.review.empty()&&p.submission.empty()&&p.query.empty());assert(p.memberRetained&&p.submissionSelected&&p.querySelected&&p.projectionAvailable);assert(x.close());});
 control("primitive cleanup refusal cannot be promoted to broadcast",[]{f.cleanup=1;CustodySession x(1);assert(x.prepare("PUBLIC"));assert(!x.signOnce());assert(!x.submitSignedOnce());assert(f.dispatches==0&&f.begins==0&&f.signs==1);assert(x.copyOriginalPublicOutcome().firstCause.present);assert(x.close());});
 control("cancel during durable sign admission preserves UNKNOWN and never enters the primitive",[]{
  CustodySession x(1);assert(x.prepare("PUBLIC"));
  f.onSignAdmission=[&]{std::thread peer([&]{x.requestCancel();});peer.join();};
  assert(!x.signOnce());assert(f.durableSignEntered&&f.signBegins==1&&f.signs==0);
  const auto before=x.copyOriginalPublicOutcome();
  assert(before.signEntered&&!before.storageConfirmed&&!before.memberRetained&&before.state=="signing-unknown");
  assert(!x.signOnce()&&!x.submitSignedOnce()&&f.signs==0&&f.dispatches==0);
  assert(x.queryOriginal()&&f.queries==1);assert(x.close()&&f.releases==1);
 });
 control("Source current lost during durable admission prevents primitive without renewing",[]{
  CustodySession x(1);assert(x.prepare("PUBLIC"));f.onSignAdmission=[]{f.failPhase=YNX_MOBILE_PQ_CURRENT_SIGN;};
  assert(!x.signOnce());assert(f.durableSignEntered&&f.signs==0&&f.begins==0&&f.saves==0);
  assert(x.copyOriginalPublicOutcome().firstCause.code==91);
  assert(x.close()&&f.releases==1&&f.saves==1);
 });
 control("runtime retired while Source current checks the same sign claim",[]{
  auto live=std::make_shared<std::atomic<bool>>(true);
  CustodySession x(1,live);assert(x.prepare("PUBLIC"));
  f.onCurrent=[&]{if(f.durableSignEntered)live->store(false);};
  assert(!x.signOnce());assert(!live->load()&&f.signs==0&&f.signBegins==1);
  assert(x.close()&&f.releases==1);
 });
 control("post ACK inspects only the signed original when new sign admission is denied",[]{
  CustodySession x(1);assert(x.prepare("PUBLIC"));
  f.onSign=[](){f.failPhase=YNX_MOBILE_PQ_CURRENT_SIGN;};
  assert(x.signOnce());assert(f.signedCurrent==1&&f.signs==1&&f.saves==1);
  assert(!x.signOnce()&&f.signBegins==1&&f.dispatches==0);assert(x.close());
 });
 control("late sign lock keeps signed outcome and original durable ACK",[]{CustodySession x(1);assert(x.prepare("PUBLIC"));f.onSign=[](){f.failPhase=YNX_MOBILE_PQ_CURRENT_SIGNED_ORIGINAL;};assert(!x.signOnce());assert(f.signedCurrent==1&&!x.submitSignedOnce()&&f.dispatches==0);auto o=x.copyOriginalPublicOutcome();assert(o.member.size()==60000&&o.storageConfirmed&&o.firstCause.code==91);assert(f.saves==1&&f.signs==1);assert(x.close());});
 control("cold recovery only reads native journal entered state",[]{CustodySession x(3);assert(x.prepare("PUBLIC-original"));assert(!x.signOnce());assert(x.queryOriginal());assert(f.queries==1&&f.borrows==0&&f.dispatches==0);assert(x.close());});
 control("cold recovery missing entered record cannot create UNKNOWN",[]{f.submitPreviouslyEntered=false;CustodySession x(3);assert(!x.prepare("PUBLIC"));assert(!x.queryOriginal());assert(f.queries==0);assert(x.close());});
 control("lost durable SIGN_ENTERED ACK never calls crypto",[]{f.signBegin=98;CustodySession x(1);assert(x.prepare("PUBLIC"));assert(!x.signOnce());assert(f.signBegins==1&&f.signs==0);assert(x.close());});
 control("same held lost sign ACK may query original without repeating sign",[]{f.signBegin=98;CustodySession x(1);assert(x.prepare("PUBLIC"));assert(!x.signOnce());assert(x.queryOriginal());assert(!x.signOnce());assert(f.queries==1&&f.signBegins==1&&f.signs==0&&f.dispatches==0);assert(x.close());});
 control("same held restore UNKNOWN may query without retrying restore",[]{f.restore=98;CustodySession x(2);assert(x.prepare("PUBLIC"));assert(!x.restoreRegisteredEmptyOnce());assert(x.queryOriginal());assert(!x.restoreRegisteredEmptyOnce());assert(f.queries==1&&f.restores==1&&f.signs==0&&f.dispatches==0);assert(x.close());});
 control("held OS UNKNOWN before sign admission queries its own receipt only",[]{f.borrow=98;CustodySession x(1);assert(x.prepare("PUBLIC"));assert(!x.signOnce());f.osAvailable=true;assert(x.queryOriginal());assert(f.signBegins==0&&f.signs==0&&f.dispatches==0&&f.queries==1);assert(x.close());});
 control("cold same-reference recapture cannot sign a second time",[]{CustodySession first(1);assert(first.prepare("PUBLIC"));assert(first.signOnce());assert(first.close());CustodySession second(1);assert(second.prepare("PUBLIC"));assert(!second.signOnce());assert(f.signs==1&&f.signBegins==2);assert(second.close());});
 control("cold signing uncertainty can query original without signing or sending",[]{f.coldFlags=1;CustodySession x(3);assert(x.prepare("PUBLIC"));assert(x.copyOriginalPublicOutcome().state=="signing-unknown");assert(x.queryOriginal());assert(f.signs==0&&f.dispatches==0&&f.queries==1);assert(x.close());});
 control("OS import UNKNOWN cold recovery never invents transaction flags",[]{f.coldFlags=0;f.osAvailable=true;CustodySession x(3);assert(x.prepare("PUBLIC-os-original"));auto first=x.copyProjection();assert(first.state=="os-operation-retained"&&!first.signEntered&&!first.submitEntered&&!first.restoreEntered&&first.osOutcome.available);assert(first.firstCause.present&&first.firstCause.code==0);assert(x.queryOriginal());assert(!x.signOnce());assert(!x.restoreRegisteredEmptyOnce());assert(f.queries==1&&f.signs==0&&f.restores==0&&f.dispatches==0&&f.borrows==0);assert(x.close());});
 control("OS recovery rejects malformed receipt projection instead of granting entry",[]{f.coldFlags=0;f.osAvailable=true;f.osPhase=0;CustodySession x(3);assert(!x.prepare("PUBLIC"));assert(!x.queryOriginal());assert(f.queries==0);assert(x.close());});
 control("cancel request closes queued signing before native credential borrow",[]{CustodySession x(1);assert(x.prepare("PUBLIC"));x.requestCancel();assert(!x.signOnce());assert(f.borrows==0&&f.signs==0);assert(x.cancel());assert(x.close());});
 control("off-thread cancel while worker borrows reaches revoke gate before ordinary open",[]{CustodySession x(1);assert(x.prepare("PUBLIC"));f.onBorrow=[&]{std::thread peer([&]{x.requestCancel();});peer.join();};assert(!x.signOnce());assert(f.cancelRequests==1&&f.liveLoans==0&&f.opens==0&&f.signs==0);assert(x.close());});
 control("request after release never forwards stale capture to Auth",[]{CustodySession x(1);assert(x.prepare("PUBLIC"));assert(x.close());x.requestCancel();x.requestRetire();assert(f.cancelRequests==0);});
 control("late retire request preserves signed bytes before refusing further effects",[]{CustodySession x(1);assert(x.prepare("PUBLIC"));f.onSign=[&]{x.requestRetire();};assert(!x.signOnce());auto out=x.copyOriginalPublicOutcome();assert(out.storageConfirmed&&out.memberRetained);assert(!x.submitSignedOnce());assert(f.dispatches==0);assert(x.close());});
 control("callback reentry cannot release native private owner mid-sign",[]{CustodySession x(1);assert(x.prepare("PUBLIC"));f.onSign=[&]{assert(!x.close());assert(!x.signOnce());};assert(!x.signOnce());assert(f.releases==0&&f.signs==1);assert(x.close());});
 control("worker keeps pthread identity across jobs and closes GC debt",[]{
  SerialCustodyWorker worker;auto held=std::make_shared<std::promise<std::shared_ptr<CustodySession>>>();auto future=held->get_future();
  worker.enqueue([&]{held->set_value(worker.prepare("PUBLIC",1));});auto session=future.get();
  auto signedDone=std::make_shared<std::promise<bool>>();auto signedFuture=signedDone->get_future();worker.enqueue([&]{signedDone->set_value(session->signOnce());});assert(signedFuture.get());session.reset();assert(worker.shutdown());assert(f.signs==1&&f.releases==1);
 });
 control("passive empty inventory never captures Source or reads OS metadata",[]{SerialCustodyWorker worker;for(int i=0;i<8;++i){auto value=worker.readPublicInventory();assert(value.heldOperations==0&&!value.workerBusy);}assert(f.captures==0&&f.borrows==0&&f.osCopies==0);assert(worker.shutdown());});
 control("passive snapshot remains readable while worker is blocked without queuing work",[]{
  SerialCustodyWorker worker;std::promise<void> entered,release;auto ready=entered.get_future();auto released=release.get_future().share();
  worker.enqueue([&]{entered.set_value();released.wait();});ready.get();
  auto value=worker.readPublicInventory();assert(value.workerBusy&&value.heldOperations==0);assert(f.captures==0&&f.borrows==0&&f.osCopies==0);
  release.set_value();assert(worker.shutdown());
 });
 control("held uncertainty snapshot copies metadata without querying or repeating effects",[]{
  SerialCustodyWorker worker;std::promise<PublicInventory> done;auto snapshot=done.get_future();f.borrow=98;f.osAvailable=true;
  worker.enqueue([&]{auto owner=worker.prepare("PUBLIC",1);assert(!owner->signOnce());});
  worker.enqueue([&]{done.set_value(worker.readPublicInventory());});auto value=snapshot.get();
  assert(value.heldOperations==1&&value.heldCoreUncertain==1&&value.heldOSUncertain==1&&value.heldOSRecorded==0);
  auto copies=f.osCopies;for(int i=0;i<8;++i)assert(worker.readPublicInventory().heldOperations==1);
  assert(f.osCopies==copies&&f.captures==1&&f.borrows==1&&f.opens==0&&f.signs==0&&f.queries==0&&f.dispatches==0);assert(worker.shutdown());
 });
 control("passive module teardown has no lifecycle binding to invalidate an owner",[]{RuntimeBinding bindings;auto owner=bindings.acquire();assert(owner&&bindings.selected(owner));assert(!bindings.selected(0)&&!bindings.alreadyClosed(0)&&!bindings.release(0));assert(!bindings.release(owner+1)&&bindings.selected(owner));assert(bindings.release(owner));});
 control("old teardown after runtime replacement cannot select or release successor",[]{RuntimeBinding bindings;auto first=bindings.acquire();assert(bindings.release(first));auto second=bindings.acquire();assert(second!=first&&bindings.alreadyClosed(first));assert(!bindings.selected(first)&&!bindings.release(first)&&bindings.selected(second));assert(!bindings.alreadyClosed(second+1));assert(bindings.release(second));});
 control("failed real worker cleanup retains the same lifecycle and prevents replacement",[]{
  RuntimeBinding bindings;auto selected=bindings.acquire();SerialCustodyWorker worker;std::promise<void> prepared;auto ready=prepared.get_future();
  worker.enqueue([&]{worker.prepare("PUBLIC",1);prepared.set_value();});ready.get();f.closeCompleted=false;assert(!worker.shutdown());
  assert(bindings.selected(selected)&&bindings.acquire()==0&&!bindings.release(selected+1));assert(f.liveCaptures==1);
  f.closeCompleted=true;assert(worker.shutdown());assert(bindings.release(selected));auto successor=bindings.acquire();assert(successor!=selected&&bindings.alreadyClosed(selected));assert(bindings.release(successor));
 });
 control("runtime retirement before prepare cannot acquire a new capture",[]{
  SerialCustodyWorker worker;worker.requestRetire();std::promise<bool> result;auto done=result.get_future();
  worker.enqueue([&]{try{worker.prepare("PUBLIC",1);result.set_value(false);}catch(...){result.set_value(true);}});
  assert(done.get());assert(f.captures==0&&f.borrows==0);assert(worker.shutdown());
 });
 control("synchronous runtime retirement revokes blocked borrow before async cleanup",[]{
  SerialCustodyWorker worker;std::promise<void> entered,release,finished;auto ready=entered.get_future(),done=finished.get_future();auto resumed=release.get_future().share();
  f.onBorrow=[&]{entered.set_value();resumed.wait();};
  worker.enqueue([&]{auto owner=worker.prepare("PUBLIC",1);assert(!owner->signOnce());finished.set_value();});ready.get();
  worker.requestRetire();assert(f.cancelRequests==1&&worker.readPublicInventory().workerBusy);
  release.set_value();done.get();assert(f.opens==0&&f.signs==0&&f.dispatches==0);assert(worker.shutdown());
 });
 std::cout<<"45 PUBLIC native bridge controls passed; real Auth/custody/JSI/IO not executed\n";
}
#endif
