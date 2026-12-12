// PUBLIC boundary doubles ONLY. This file is never a production link input.
// It implements the four real Auth signatures against one test inventory and a
// PUBLIC Native-host drain model, NOT protected Auth/Root or a real SDK Reader.
#include "normal_native_backend_private.hpp"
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
// Explicit PUBLIC profile inventory, not a production qualifier or filesystem
// profile. The new strong companions retain its selected/actor/lifetime state.
static const std::thread::id publicProfileActor=std::this_thread::get_id();
static bool publicProfileSelected=false,publicProfileRetired=false,publicProfileClosed=false,publicProfileCloseReentered=false;
static size_t publicProfileCurrentCalls=0,publicProfileCloseCalls=0,publicProfileRejectAt=0;
static bool parse(const char*s,std::array<uint8_t,32>&out){if(strlen(s)!=64)return false;for(size_t i=0;i<32;i++){auto h=[](char c)->int{return c>='0'&&c<='9'?c-'0':c>='a'&&c<='f'?c-'a'+10:-1;};int a=h(s[2*i]),b=h(s[2*i+1]);if(a<0||b<0)return false;out[i]=uint8_t(a*16+b);}return true;}
static launch::Deadline deadline(){return std::chrono::steady_clock::now()+std::chrono::seconds(8);}
static bool io(int fd,uint8_t*p,size_t n,bool writing){auto end=deadline();while(n&&std::chrono::steady_clock::now()<end){pollfd f{fd,short(writing?POLLOUT:POLLIN),0};if(poll(&f,1,20)<0&&errno!=EINTR)return false;ssize_t k=writing?send(fd,p,n,0):recv(fd,p,n,0);if(k<0&&(errno==EINTR||errno==EAGAIN||errno==EWOULDBLOCK))continue;if(k<=0)return false;p+=k;n-=size_t(k);}return !n;}
static bool readFrame(int fd,sdk::Bytes&b){b.resize(97);if(!io(fd,b.data(),97,false))return false;size_t n=0;for(size_t k=93;k<97;k++)n=(n<<8)|b[k];if(n>wire::maxPayloadBytes)return false;b.resize(97+n);return !n||io(fd,b.data()+97,n,false);}

namespace ynx::auth::mobile::receipt {
struct OriginalEngineSource {
  std::thread::id actor=std::this_thread::get_id();
  EngineSelection selection{1,"PUBLIC-macos","PUBLIC-reference-DATA-only","PUBLIC-chain",
    "0x0000000000000000000000000000000000000001","PUBLIC-source","PUBLIC-instance",41,1893456000000ULL};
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
  ap::SourceOutcome bind(ap::SourceBoundAccountAcquisition*p,auth::OriginalEngineSource*s){loan=p;source=s;return loan->bindOriginalChild(*this,s);}
  ap::SourceOutcome productive(ap::GenuineAccountChannel*&out){return loan->originalChannelForChild(*this,source,out);}
  ap::SourceOutcome cleanup(ap::GenuineAccountChannel*&out){return loan->originalCleanupChannelForChild(*this,source,out);}
  ap::SourceOutcome parent(ap::OriginalSourceParent*&out){return loan->originalParentForChild(*this,source,out);}
  ap::SourceOutcome parentDrained(ap::OriginalSourceParent&parent){return loan->completeOriginalParentBridge(*this,parent);}
  bool refusesDrainWhileParentHeld(){ap::OriginalChildDrainToken token(*loan,*this);return loan->completeOriginalChildDrain(std::move(token)).local==ap::SourceLocalFailure::InvalidDrainToken;}
  bool cleanupOriginalFrames(){
    ap::GenuineAccountChannel*channel=nullptr;if(cleanup(channel).failed()||!channel||!channel->current())return false;
    publicWireCreated=true;
    // PUBLIC SDK frame DATA, no OPEN/account selector or real Reader creation.
    // A genuine Native host must instead inspect its OWN actual Reader/Host
    // inventories before issuing this private token in its production body.
    for(unsigned k=0;k<3;k++){
      wire::FrameDATA request;request.operation=k==0?sdk::Operation::Retire:k==1?sdk::Operation::Join:sdk::Operation::Close;request.sequence=k+1;request.reader.fill(0x41);
      auto raw=wire::encodeFrameDATA(request);sdk::Bytes reply{0xa5};auto r=channel->originalFrameExchange(raw,reply,deadline());
      if(!r.complete||r.unknown||r.rootAdmission||r.sourceAdmission)return false;
      auto response=wire::decodeFrameDATA(reply);
      if(response.operation!=request.operation||response.sequence!=request.sequence||response.reader!=request.reader||response.status!=(k==2?wire::Status::Closed:wire::Status::OK))return false;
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
static launch::IndependentImages qualifiedPins;
static std::unique_ptr<normal::OriginalBackendLoan> entryPolicyLoan;
int ynxPublicOriginalHostMain(); // actual normal main TU, test-only symbol rename
namespace ynx::network::normalnative::qualified {
Outcome readOriginalNormalHostProfile(Profile&out)noexcept{
 // PUBLIC independent expectations supplied by the actual test parent, never
 // by the bootstrap; production has no definition of this qualification.
 if(publicProfileActor!=std::this_thread::get_id()||publicProfileSelected||publicProfileClosed)return{normal::Failure::StartupFailed,{}};
 publicProfileSelected=true;out.independentlyExpectedImages=qualifiedPins;
 // Reentry must not deadlock and cannot start another holder.
 if(startupOriginalNormalNativeBackend().failure!=normal::Failure::AlreadyStarted)return{normal::Failure::StartupFailed,{}};
 if(testMode=="profile-retire")retireOriginalNormalNativeBackend();
 return{};
}
Outcome assertOriginalNormalHostProfileCurrent()noexcept{
 if(publicProfileActor!=std::this_thread::get_id())return{normal::Failure::WrongActor,{}};
 ++publicProfileCurrentCalls;
 if(!publicProfileSelected||publicProfileRetired||publicProfileClosed||(publicProfileRejectAt&&publicProfileCurrentCalls>=publicProfileRejectAt))return{normal::Failure::StartupFailed,{}};
 return{};
}
Outcome retireOriginalNormalHostProfile()noexcept{
 if(publicProfileActor!=std::this_thread::get_id())return{normal::Failure::WrongActor,{}};
 publicProfileRetired=true;return{};
}
Outcome closeOriginalNormalHostProfile()noexcept{
 if(publicProfileActor!=std::this_thread::get_id())return{normal::Failure::WrongActor,{}};
 ++publicProfileCloseCalls;
 if(testMode=="profile-close-reentry"){
  puts("PUBLIC_PROFILE_CLOSE_ENTERING_REENTRANT_BACKEND_CLOSE");fflush(stdout);
  if(closeOriginalNormalNativeBackend().failure!=normal::Failure::Pending||borrowOriginalNormalNativeBackend().owner)return{normal::Failure::StartupFailed,{}};
  publicProfileCloseReentered=true;
 }
 publicProfileRetired=true;publicProfileClosed=true;return{};
}
int runOriginalNativeAccountHost()noexcept{
 if(testMode=="main-pending"){
  auto borrowed=borrowOriginalNormalNativeBackend();if(!borrowed.owner||borrowed.failure.failed())return 191;
  entryPolicyLoan=std::move(borrowed.owner);
 }
 return 0;
}
}
int main(int argc,char**argv){
 if(argc!=6)return 90;
 if(!parse(argv[2],qualifiedPins.parentCreator)||!parse(argv[3],qualifiedPins.coreChild)||!parse(argv[4],qualifiedPins.nativeChild))return 91;
 const bool core=strcmp(argv[1],"core")==0;
 testMode=argv[5];
 if(core){
  auto captured=launch::captureOriginalLaunch(launch::Role::CoreProducer,qualifiedPins,deadline());
  if(!captured.owner||captured.failure!=launch::Failure::None)return 92;
  sleep(3);return 0;
 }
 if(testMode=="main-pending"){
  // Execute the ACTUAL entry function against the actual process backend.
  // Return80 is a fault policy; this harness then unwinds its controlled loan.
  // A real process exit would close OS handles and require parent reconciliation.
  if(ynxPublicOriginalHostMain()!=80||!entryPolicyLoan||entryPolicyLoan->close().failed()||normal::closeOriginalNormalNativeBackend().failed())return 111;
  entryPolicyLoan.reset();
  puts("PUBLIC_ACTUAL_MAIN_PENDING_RETURN80_UNKNOWN_NO_SUCCESS_PROCESS_HARNESS_DRAINED");
  puts("PUBLIC_NORMAL_STARTUP_ONCE_SOURCE_PARTIAL_TYPED_SETTLE_PENDING_CUSTODY_NOT_ROOT");fflush(stdout);sleep(1);return 0;
 }
 if(normal::borrowOriginalNormalNativeBackend().owner)return 93;
 auto started=normal::startupOriginalNormalNativeBackend();
 if(testMode=="profile-retire"){
  if(started.failure!=normal::Failure::Retired||normal::borrowOriginalNormalNativeBackend().owner||normal::closeOriginalNormalNativeBackend().failed())return 109;
  puts("PUBLIC_NORMAL_STARTUP_ONCE_SOURCE_PARTIAL_TYPED_SETTLE_PENDING_CUSTODY_NOT_ROOT");fflush(stdout);sleep(1);return 0;
 }
 if(started.failed())return 94;
 if(normal::startupOriginalNormalNativeBackend().failure!=normal::Failure::AlreadyStarted)return 95;
 auto borrowed=normal::borrowOriginalNormalNativeBackend();if(!borrowed.owner||borrowed.failure.failed()||borrowed.owner->current().failed())return 96;
 if(borrowed.owner->close().failed())return 97;
 auth::OriginalEngineSource source;auth::publicInventory=&source;source.getterFailure={true,0};
 auto acquired=normal::acquireOriginalNormalSourceAccount(&source);
 if(!acquired.backend||!acquired.account.owner||!acquired.account.failure.sourceFailure.present||acquired.account.failure.sourceFailure.code!=0)return 98;
 if((testMode=="auth-retire"&&acquired.failure.failure!=normal::Failure::Retired)||(testMode!="auth-retire"&&acquired.failure.failed()))return 110;
 ynx::native::accountproof::OriginalAccountPurposeChild child;
 if(child.bind(acquired.account.owner,&source).failed())return 99;
 if(normal::closeOriginalNormalNativeBackend().failure!=normal::Failure::Pending||acquired.backend->close().failure!=normal::Failure::Pending)return 100;
 if(!child.releaseBackend(*acquired.backend).failed())return 101;
 if(child.settle().failed())return 102;
 auto d=acquired.account.owner->close(deadline());if(!d.complete||source.borrowers)return 103;
 if(child.releaseBackend(*acquired.backend).failed())return 104;
 if(!child.releaseBackend(*acquired.backend).failed())return 105; // stale pointer comparison only, never dereferenced
 acquired.account.owner=nullptr;
 if(acquired.backend->close().failed())return 106;
 auto closed=normal::closeOriginalNormalNativeBackend();
 // Only the exact typed Source settlement can discharge transferred account
 // custody. Local backend close still claims no remote acknowledgement.
 if(closed.failed())return 107;
 if(normal::borrowOriginalNormalNativeBackend().owner)return 108;
 puts("PUBLIC_NORMAL_STARTUP_ONCE_SOURCE_PARTIAL_TYPED_SETTLE_PENDING_CUSTODY_NOT_ROOT");fflush(stdout);sleep(1);return 0;
}
