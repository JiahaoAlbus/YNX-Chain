// PUBLIC boundary doubles ONLY. This file is never a production link input.
// It implements the four real Auth signatures against one test inventory and a
// PUBLIC Native-host drain model, NOT protected Auth/Root or a real SDK Reader.
#include "normal_native_backend_private.hpp"
#include "fresh_scope_broker_private.hpp"
#include "OriginalAccountPurposeChildPrivate.hpp"
#include "MobileAccountProofWireDATA.hpp"
#include <algorithm>
#include <atomic>
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <fcntl.h>
#include <future>
#include <poll.h>
#include <thread>
#include <sys/socket.h>
#include <unistd.h>

namespace ap=ynx::network::accountproof;
namespace launch=ynx::network::current4launch;
namespace sdk=ynx::sdk::mobile::accountproof;
namespace wire=sdk::wire;
namespace auth=ynx::auth::mobile::receipt;
static std::string testMode;
static const std::thread::id publicProfileActor=std::this_thread::get_id();
static bool publicProfileSelected=false,publicProfileRetired=false,publicProfileClosed=false;
static bool parse(const char*s,std::array<uint8_t,32>&out){if(strlen(s)!=64)return false;for(size_t i=0;i<32;i++){auto h=[](char c)->int{return c>='0'&&c<='9'?c-'0':c>='a'&&c<='f'?c-'a'+10:-1;};int a=h(s[2*i]),b=h(s[2*i+1]);if(a<0||b<0)return false;out[i]=uint8_t(a*16+b);}return true;}
static launch::Deadline deadline(){return std::chrono::steady_clock::now()+std::chrono::seconds(8);}
static bool io(int fd,uint8_t*p,size_t n,bool writing){auto end=deadline();while(n&&std::chrono::steady_clock::now()<end){pollfd f{fd,short(writing?POLLOUT:POLLIN),0};if(poll(&f,1,20)<0&&errno!=EINTR)return false;ssize_t k=writing?send(fd,p,n,0):recv(fd,p,n,0);if(k<0&&(errno==EINTR||errno==EAGAIN||errno==EWOULDBLOCK))continue;if(k<=0)return false;p+=k;n-=size_t(k);}return !n;}
static bool readFrame(int fd,sdk::Bytes&b){b.resize(97);if(!io(fd,b.data(),97,false))return false;size_t n=0;for(size_t k=93;k<97;k++)n=(n<<8)|b[k];if(n>wire::maxPayloadBytes)return false;b.resize(97+n);return !n||io(fd,b.data()+97,n,false);}

namespace ynx::auth::mobile::receipt {
struct OriginalEngineSource {
  std::thread::id actor=std::this_thread::get_id();
  EngineSelection selection{1,"PUBLIC-macos","PUBLIC-reference-DATA-only","ynx_642399-1",
    "0xae45b350fbc6f5e66aa18c43fe464f0c5229a7e0","PUBLIC-source","PUBLIC-instance",10,1893456000000ULL};
  ap::AuthFailure currentFailure{},getterFailure{},retainFailure{},releaseFailure{};
  size_t currentCalls=0,getterCalls=0,retainCalls=0,releaseCalls=0,borrowers=0;
  bool shortDeadline=false,deadlineFixed=false;
};
static OriginalEngineSource* publicInventory=nullptr;
ynx::core::mobile::registered::Failure originalEngineSourceCurrent(OriginalEngineSource*p)noexcept{
  if(p!=publicInventory)return{true,700};if(p->actor!=std::this_thread::get_id())return{true,701};++p->currentCalls;
  if(p->shortDeadline&&p->deadlineFixed&&uint64_t(std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count())>=p->selection.deadlineMs)return{true,715};
  return p->currentFailure;
}
ynx::core::mobile::registered::Failure readOriginalEngineSelection(OriginalEngineSource*p,EngineSelection&out)noexcept{
  auto f=originalEngineSourceCurrent(p);if(f.present)return f;++p->getterCalls;if(p->getterFailure.present)return p->getterFailure;
  if(p->shortDeadline&&!p->deadlineFixed){p->deadlineFixed=true;p->selection.deadlineMs=uint64_t(std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count())+300;}
  try{auto copy=p->selection;f=originalEngineSourceCurrent(p);if(f.present)return f;out=std::move(copy);return{};}catch(...){return{true,702};}
}
ynx::core::mobile::registered::Failure retainOriginalEngineSource(OriginalEngineSource*p)noexcept{
  auto f=originalEngineSourceCurrent(p);if(f.present)return f;
  auto reentrant=ynx::network::normalnative::borrowOriginalNormalNativeBackend();
  if(!reentrant.owner||reentrant.failure.failed()||reentrant.owner->close().failed())return{true,799};
  if(testMode=="auth-retire")ynx::network::normalnative::retireOriginalNormalNativeBackend();
  ++p->retainCalls;if(p->retainFailure.present)return p->retainFailure;++p->borrowers;return{};
}
ynx::core::mobile::registered::Failure releaseOriginalEngineSource(OriginalEngineSource*p)noexcept{
  if(p!=publicInventory||p->actor!=std::this_thread::get_id()||!p->borrowers)return{true,703};++p->releaseCalls;if(p->releaseFailure.present)return p->releaseFailure;--p->borrowers;return{};
}
}
namespace ynx::native::accountproof {
namespace auth=ynx::auth::mobile::receipt;
namespace sdk=ynx::sdk::mobile::accountproof;
namespace wire=sdk::wire;
struct OriginalAccountPurposeChild {
  ap::SourceBoundAccountAcquisition* loan=nullptr;
  auth::OriginalEngineSource* source=nullptr;
  bool publicWireCreated=false,publicWireDrained=false;
  uint64_t sequence=1;std::array<uint8_t,32>reader{};
  ap::SourceOutcome bind(ap::SourceBoundAccountAcquisition*p,auth::OriginalEngineSource*s){loan=p;source=s;return loan->bindOriginalChild(*this,s);}
  ap::SourceOutcome productive(ap::GenuineAccountChannel*&out){return loan->originalChannelForChild(*this,source,out);}
  ap::SourceOutcome cleanup(ap::GenuineAccountChannel*&out){return loan->originalCleanupChannelForChild(*this,source,out);}
  ap::SourceOutcome parent(ap::OriginalSourceParent*&out){return loan->originalParentForChild(*this,source,out);}
  ap::SourceOutcome parentDrained(ap::OriginalSourceParent&parent){return loan->completeOriginalParentBridge(*this,parent);}
  bool refusesDrainWhileParentHeld(){ap::OriginalChildDrainToken token(*loan,*this);return loan->completeOriginalChildDrain(std::move(token)).local==ap::SourceLocalFailure::InvalidDrainToken;}

  bool openRead(){
   ap::GenuineAccountChannel*channel=nullptr;if(productive(channel).failed()||!channel)return false;
   for(unsigned k=0;k<2;k++){
    wire::FrameDATA request;request.operation=k?sdk::Operation::Read:sdk::Operation::Open;request.sequence=sequence++;request.reader=reader;
    auto original=wire::encodeFrameDATA(request);sdk::Bytes reply;auto result=channel->originalFrameExchange(original,reply,deadline());
    if(!result.complete||result.unknown||result.rootAdmission||result.sourceAdmission)return false;
    auto response=wire::decodeFrameDATA(reply);if(response.operation!=request.operation||response.sequence!=request.sequence)return false;
    if(k==0){if(response.status!=wire::Status::OK||wire::zero(response.reader))return false;reader=response.reader;publicWireCreated=true;}
    else if(response.reader!=reader||(response.status!=wire::Status::OK&&response.status!=wire::Status::NotReady))return false;
   }
   return true;
  }
  bool cleanupOriginalFrames(){
   ap::GenuineAccountChannel*channel=nullptr;if(cleanup(channel).failed()||!channel)return false;
   for(unsigned k=0;k<3;k++){
    wire::FrameDATA request;request.operation=k==0?sdk::Operation::Retire:k==1?sdk::Operation::Join:sdk::Operation::Close;request.sequence=sequence++;request.reader=reader;
    auto original=wire::encodeFrameDATA(request);sdk::Bytes reply;auto result=channel->originalFrameExchange(original,reply,deadline());
    if(!result.complete||result.unknown)return false;auto response=wire::decodeFrameDATA(reply);
    if(response.operation!=request.operation||response.sequence!=request.sequence||response.reader!=reader)return false;
    if(k==2){if(response.status!=wire::Status::Closed)return false;}else if(response.status!=wire::Status::OK&&response.status!=wire::Status::Failed)return false;
   }
   publicWireDrained=true;return true;
  }
  ap::SourceOutcome releaseBackend(ynx::network::normalnative::OriginalBackendLoan& backend){return backend.releaseClosedOriginalAccount(loan);}
  ap::SourceOutcome settle(){
    if(publicWireCreated&&!publicWireDrained){ap::SourceOutcome f;f.local=ap::SourceLocalFailure::ChildDrainPending;return f;}
    // Known empty PUBLIC Reader inventory is the required normal partial path.
    loan->retire();ap::OriginalChildDrainToken token(*loan,*this);
    auto f=loan->completeOriginalChildDrain(std::move(token));
    if(!f.failed()){
      if(loan->completeOriginalChildDrain(std::move(token)).local!=ap::SourceLocalFailure::InvalidDrainToken)std::abort();
      ap::OriginalChildDrainToken fresh(*loan,*this);
      if(loan->completeOriginalChildDrain(std::move(fresh)).local!=ap::SourceLocalFailure::InvalidDrainToken)std::abort();
    }
    return f;
  }
};
}


namespace normal=ynx::network::normalnative;
static launch::IndependentImages expectedPins;
namespace ynx::network::normalnative::qualified {
Outcome readOriginalNormalHostProfile(Profile&out)noexcept{
 if(publicProfileActor!=std::this_thread::get_id()||publicProfileSelected||publicProfileClosed)return{Failure::StartupFailed,{}};
 publicProfileSelected=true;out.independentlyExpectedImages=expectedPins;return{};
}
Outcome assertOriginalNormalHostProfileCurrent()noexcept{
 if(publicProfileActor!=std::this_thread::get_id())return{Failure::WrongActor,{}};
 if(!publicProfileSelected||publicProfileRetired||publicProfileClosed)return{Failure::StartupFailed,{}};return{};
}
Outcome retireOriginalNormalHostProfile()noexcept{
 if(publicProfileActor!=std::this_thread::get_id())return{Failure::WrongActor,{}};
 publicProfileRetired=true;return{};
}
Outcome closeOriginalNormalHostProfile()noexcept{
 if(publicProfileActor!=std::this_thread::get_id())return{Failure::WrongActor,{}};
 publicProfileRetired=true;publicProfileClosed=true;return{};
}
int runOriginalNativeAccountHost()noexcept{return 0;}
}
static bool settle(normal::AccountAcquisition&acquired,ynx::native::accountproof::OriginalAccountPurposeChild&child){
 auto*loan=acquired.account.owner;loan->retire();
 if(child.publicWireCreated&&!child.cleanupOriginalFrames())return false;
 if(child.settle().failed())return false;auto drain=loan->close(deadline());
 if(!drain.complete||drain.sourceBorrowHeld||drain.remoteCompletionKnown||drain.remotePhysicalComplete)return false;
 if(child.releaseBackend(*acquired.backend).failed())return false;acquired.account.owner=nullptr;
 return !acquired.backend->close().failed();
}
int main(int argc,char**argv){
 if(argc!=6||strcmp(argv[1],"native"))return 90;
 if(!parse(argv[2],expectedPins.parentCreator)||!parse(argv[3],expectedPins.coreChild)||!parse(argv[4],expectedPins.nativeChild))return 91;
 testMode=argv[5];if(normal::startupOriginalNormalNativeBackend().failed())return 92;
 auto ready=normal::pollOriginalFreshStop(std::chrono::steady_clock::now()+std::chrono::milliseconds(1));if(ready.failure.failed()||ready.requested)return 93;
 // PUBLIC test barrier only: wait for original Core's real App construction
 // before the FIRST Source getter/retain/BIND. This changes no Source window
 // or product NodeStart/proofReady behavior and is not a production callback.
 const auto readyUntil=std::chrono::steady_clock::now()+std::chrono::seconds(30);
 while(access("release-fresh-source",F_OK)!=0&&std::chrono::steady_clock::now()<readyUntil)std::this_thread::sleep_for(std::chrono::milliseconds(2));
 if(access("release-fresh-source",F_OK)!=0)return 109;
 auth::OriginalEngineSource first;auth::publicInventory=&first;
 const bool recovery=testMode=="fresh-ack-loss"||testMode=="fresh-ack-late"||testMode=="fresh-ack-partial";
 if(testMode=="fresh-retain-zero")first.retainFailure={true,0};
 auto a=normal::acquireOriginalNormalSourceAccount(&first);
 if(!a.backend||!a.account.owner||(!recovery&&a.failure.failed()))return 94;
 ynx::native::accountproof::OriginalAccountPurposeChild childA;
 if(childA.bind(a.account.owner,&first).failed())return 95;
 if(recovery){
  if(!a.failure.failed()||!a.freshUnknown||a.freshScope!=1||first.borrowers!=1)return 111;
  puts("PUBLIC_FRESH_UNKNOWN_ORIGINAL_SCOPE_HELD_NO_REPLAY");fflush(stdout);
  const auto releaseUntil=std::chrono::steady_clock::now()+std::chrono::seconds(20);
  while(access("release-fresh-query",F_OK)!=0&&std::chrono::steady_clock::now()<releaseUntil)std::this_thread::sleep_for(std::chrono::milliseconds(2));
  if(access("release-fresh-query",F_OK)!=0)return 112;
  auto observed=a.backend->freshScopeStatus();
  if(observed.failure!=ynx::network::freshscope::Failure::None||observed.scope!=1||(observed.status!=1&&observed.status!=2&&observed.status!=3&&observed.status!=5))return 113;
  // A genuine local REFUSED after Source cancellation is a recovered original
  // outcome, never successful execution. Preserve its original presence/code.
  printf("PUBLIC_ORIGINAL_SCOPE_READ_ONLY_RESULT status=%u failurePresent=%u failureCode=%d\n",observed.status,unsigned(observed.receiverFailure.present),observed.receiverFailure.code);fflush(stdout);
  if(a.backend->freshScopeStatus().failure!=ynx::network::freshscope::Failure::Unknown)return 114;
  auth::OriginalEngineSource denied;auth::publicInventory=&denied;
  auto refused=normal::acquireOriginalNormalSourceAccount(&denied);
  if(!refused.failure.failed()||refused.account.owner||refused.freshScope||denied.currentCalls||denied.getterCalls||denied.retainCalls||denied.borrowers)return 115;
  if(refused.backend&&refused.backend->close().failed())return 116;
  auth::publicInventory=&first;
  if(!settle(a,childA))return 117;
  puts("PUBLIC_FRESH_RECOVERED_READ_ONLY_NO_NEW_SCOPE_OR_AUTH");fflush(stdout);
 }else if(testMode=="fresh-retain-zero"){
  if(!a.account.failure.sourceFailure.present||a.account.failure.sourceFailure.code!=0||first.borrowers||a.freshScope)return 96;
  if(!settle(a,childA))return 97;
 }else{
  if(a.account.failure.failed()||a.freshScope!=1||a.freshUnknown||a.freshReceiverFailure.present||!childA.openRead())return 98;
  auto observed=a.backend->freshScopeStatus();if(observed.failure!=ynx::network::freshscope::Failure::None||observed.scope!=1||(observed.status!=1&&observed.status!=2)||observed.receiverFailure.present)return 110;
  if(testMode!="stop-active"&&!settle(a,childA))return 99;
 }
 auth::OriginalEngineSource second;
 if(testMode!="stop-active"&&!recovery){
  second.selection.sourceId="PUBLIC-source-second";second.selection.instanceId="PUBLIC-instance-second";auth::publicInventory=&second;
  auto b=normal::acquireOriginalNormalSourceAccount(&second);if(!b.backend||!b.account.owner||b.failure.failed()||b.account.failure.failed()||b.freshUnknown||b.freshScope!=(testMode=="fresh-retain-zero"?1u:2u))return 100;
  ynx::native::accountproof::OriginalAccountPurposeChild childB;
  if(childB.bind(b.account.owner,&second).failed()||!childB.openRead()||!settle(b,childB))return 101;
  puts("PUBLIC_FRESH_TWO_SOURCES_NEW_PAIRS_CLOSED_SAME_CAPTURE_NOT_ROOT");fflush(stdout);
 }else if(!recovery){puts("PUBLIC_FRESH_SCOPE_READER_ACTIVE_CORE_MUST_REMAIN_ALIVE");fflush(stdout);}
 const auto until=std::chrono::steady_clock::now()+std::chrono::seconds(10);
 bool stop=false;while(std::chrono::steady_clock::now()<until){auto observed=normal::pollOriginalFreshStop(std::chrono::steady_clock::now()+std::chrono::milliseconds(20));if(observed.failure.failed())return 102;if(observed.requested){stop=true;break;}}
 if(!stop){puts("PUBLIC_STOP_POLL_LOOP_EXPIRED_WITHOUT_READING_COMPLETE_STOP_RETURN103_NOT_ACK");fflush(stdout);return 103;}
 if(testMode=="stop-active"){
  if(normal::acknowledgeOriginalFreshStop().failure!=normal::Failure::Pending)return 104;
  puts("PUBLIC_NO_ACK_WHILE_FRESH_READER_SOURCE_BACKEND_LOAN_PENDING_CORE_ALIVE");fflush(stdout);
  if(!settle(a,childA))return 105;
 }
 auto ack=normal::acknowledgeOriginalFreshStop();if(ack.failed())return 106;
 if(normal::borrowOriginalNormalNativeBackend().owner)return 107;
 if(normal::closeOriginalNormalNativeBackend().failed())return 108;
 printf("PUBLIC_FRESH_BROKER_%s_STOP_ACK_ONLY_AFTER_TYPED_SOURCE_DRAIN_NOT_ROOT\n",testMode.c_str());fflush(stdout);sleep(1);return 0;
}
