// PUBLIC boundary doubles ONLY. This file is never a production link input.
// It implements the four real Auth signatures against one test inventory and a
// PUBLIC Native-host drain model, NOT protected Auth/Root or a real SDK Reader.
#include "account_source_acquisition_private.hpp"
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
  auto f=originalEngineSourceCurrent(p);if(f.present)return f;++p->retainCalls;if(p->retainFailure.present)return p->retainFailure;++p->borrowers;return{};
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
static uint64_t number(const uint8_t*p,unsigned n){uint64_t v=0;while(n--)v=(v<<8)|*p++;return v;}
static bool sourceFrame(int fd,uint8_t&kind,sdk::Bytes&body){
  uint8_t h[16];if(!io(fd,h,16,false)||memcmp(h,"YNXSPAR1",8)||h[8]||h[9]!=1||h[11])return false;kind=h[10];size_t n=number(h+12,4);if(n>1024)return false;body.resize(n);return !n||io(fd,body.data(),n,false);
}
static int server(int fd,int parentFD,uint64_t generation,const std::string&mode){
  uint8_t kind;sdk::Bytes body;if(!sourceFrame(parentFD,kind,body))return 174;
  if(mode=="source-getter-zero"||mode=="source-retain-zero"){
    if(kind!=2||body.size()!=20||number(body.data(),8)!=generation||number(body.data()+8,4)!=1||number(body.data()+12,4)!=0||number(body.data()+16,4)!=5)return 175;
    puts("PUBLIC_PREBIND_CANCEL_PRESENCE1_CODE0_NOT_SOURCE");fflush(stdout);
  }else{
    const std::string owner="0x0000000000000000000000000000000000000001";
    if(kind!=1||body.size()<72||number(body.data(),8)!=generation||number(body.data()+8,8)!=1893456000000ULL||number(body.data()+16,8)!=41||!std::equal(owner.begin(),owner.end(),body.begin()+24))return 176;
    size_t a=number(body.data()+66,2),b=number(body.data()+68,2),c=number(body.data()+70,2);
    if(a!=12||b!=13||c!=15||body.size()!=72+a+b+c)return 177;
    const std::string originals="PUBLIC-chainPUBLIC-sourcePUBLIC-instance";if(!std::equal(originals.begin(),originals.end(),body.begin()+72))return 178;
    if(!sourceFrame(parentFD,kind,body)||kind!=2||body.size()!=20||number(body.data(),8)!=generation)return 179;
    const uint32_t reason=mode=="source-revoked"?2:mode=="source-changed"?3:1;
    if(number(body.data()+16,4)!=reason||number(body.data()+8,4)!=(mode=="source-revoked"?1u:0u)||number(body.data()+12,4)!=(mode=="source-revoked"?714u:0u))return 180;
    puts("PUBLIC_ORIGINAL_SOURCE_BIND_THEN_TERMINAL_CANCEL_NO_RENEWAL_NOT_ROOT");fflush(stdout);
  }
  if(mode=="source-getter-zero"||mode=="source-retain-zero"||mode=="source-changed"){
    uint8_t b;return io(fd,&b,1,false)?170:0;
  }
  for(unsigned k=0;k<3;k++){
    sdk::Bytes raw;if(!readFrame(fd,raw))return 171;auto request=wire::decodeFrameDATA(raw);
    if(request.operation!=(k==0?sdk::Operation::Retire:k==1?sdk::Operation::Join:sdk::Operation::Close)||request.sequence!=k+1||!request.payload.empty())return 172;
    wire::FrameDATA response;response.operation=request.operation;response.sequence=request.sequence;response.reader=request.reader;response.status=k==2?wire::Status::Closed:wire::Status::OK;
    auto bytes=wire::encodeFrameDATA(response);if(!io(fd,bytes.data(),bytes.size(),true))return 173;
  }
  puts("PUBLIC_SOURCE_CLEANUP_THREE_ORIGINAL97_FRAMES_NO_OPEN_OWNER_NOT_ROOT");fflush(stdout);return 0;
}
static bool waitFile(const char*name){auto until=deadline();while(access(name,F_OK)!=0&&std::chrono::steady_clock::now()<until)std::this_thread::sleep_for(std::chrono::milliseconds(2));return access(name,F_OK)==0;}
int main(int argc,char**argv){
  if(argc!=6)return 90;auto role=strcmp(argv[1],"core")==0?launch::Role::CoreProducer:launch::Role::NativeClient;
  launch::IndependentImages pins;if(!parse(argv[2],pins.parentCreator)||!parse(argv[3],pins.coreChild)||!parse(argv[4],pins.nativeChild))return 91;
  std::string mode=argv[5];std::vector<uint8_t>original;uint8_t buf[2048];
  while(true){pollfd p{STDIN_FILENO,POLLIN,0};if(poll(&p,1,10000)<=0)return 92;ssize_t n=read(STDIN_FILENO,buf,sizeof buf);if(n<0&&errno==EINTR)continue;if(n<0)return 93;if(!n)break;original.insert(original.end(),buf,buf+n);if(original.size()>13376)return 94;}
  if(original.size()<64||original[8]!=0||original[9]!=3)return 95;
  size_t tail=original.size()-48;uint32_t accountFD=0,parentFD=0;for(size_t k=tail+4;k<tail+8;k++)accountFD=(accountFD<<8)|original[k];for(size_t k=tail+28;k<tail+32;k++)parentFD=(parentFD<<8)|original[k];
  int input[2];if(pipe(input)||dup2(input[0],STDIN_FILENO)<0)return 96;close(input[0]);
  std::thread pass([&]{size_t at=0;while(at<original.size()){ssize_t n=write(input[1],original.data()+at,original.size()-at);if(n<0&&errno==EINTR)continue;if(n<=0)break;at+=size_t(n);}close(input[1]);});
  auto captured=launch::captureOriginalLaunch(role,pins,deadline());pass.join();if(!captured.owner||captured.failure!=launch::Failure::None)return 97;
  auth::OriginalEngineSource source;auth::publicInventory=&source;
  if(role==launch::Role::CoreProducer){
    auto wrong=captured.owner->acquireSourceBoundAccount(&source);
    if(wrong.owner||wrong.failure.local!=ap::SourceLocalFailure::WrongLaunch||source.currentCalls||source.retainCalls||source.getterCalls||fcntl(int(accountFD),F_GETFD)<0)return 98;
    puts("PUBLIC_SOURCE_CORE_ROLE_REJECTED_WITHOUT_CONSUMING_CHANNEL_OR_AUTH");fflush(stdout);
    int code=server(int(accountFD),int(parentFD),captured.owner->readback().generation,mode);if(code){printf("PUBLIC_SOURCE_SERVER_FAILURE=%d\n",code);fflush(stdout);}sleep(1);return code;
  }
  if(mode=="source-getter-zero")source.getterFailure={true,0};
  if(mode=="source-retain-zero")source.retainFailure={true,0};
  if(mode=="source-parent-deadline")source.shortDeadline=true;
  auto acquired=captured.owner->acquireSourceBoundAccount(&source);if(!acquired.owner)return 99;
  auto*loan=acquired.owner;ynx::native::accountproof::OriginalAccountPurposeChild host;
  if(host.bind(loan,&source).failed())return 100;
  if(mode=="source-parent-cancel"||mode=="source-parent-deadline"||mode=="source-parent-loss"){
    if(acquired.failure.failed()||source.borrowers!=1)return 181;
    printf("PUBLIC_SOURCE_PARENT_BIND_PUBLISHED DEADLINE_MS=%llu FIRST_GETTER_FIXED=%d NOT_ROOT\n",(unsigned long long)source.selection.deadlineMs,source.deadlineFixed);fflush(stdout);
    if(!waitFile("release-source-parent"))return 182;
    if(mode=="source-parent-deadline"&&!waitFile("release-source-deadline"))return 183;
    if(mode=="source-parent-loss"){if(shutdown(int(parentFD),SHUT_RDWR))return 184;if(!loan->current().failed())return 185;}
    else loan->retire();
    if(host.settle().failed())return 186;
    auto done=loan->close(deadline());if(!done.complete||done.sourceBorrowHeld||done.originalParentHeld||done.remoteCompletionKnown||done.remotePhysicalComplete||source.borrowers||source.releaseCalls!=1||!loan->isClosed())return 187;
    if(loan->releaseClosed().failed())return 188;
    printf("PUBLIC_SOURCE_ACCOUNT_%s_BOUNDARY_COMPLETE_NOT_ROOT\n",mode.c_str());fflush(stdout);sleep(1);return 0;
  }
  if(mode=="source-getter-zero"||mode=="source-retain-zero"){
    if(!acquired.failure.sourceFailure.present||acquired.failure.sourceFailure.code!=0)return 101;
    auto held=loan->close(deadline());if(held.complete||held.originalChildDrained||held.localPhysicalClosed||source.releaseCalls)return 102;
    if(source.borrowers!=(mode=="source-getter-zero"?1u:0u))return 103;
    if(host.settle().failed())return 104;
    auto done=loan->close(deadline());if(!done.complete||!loan->isClosed()||source.borrowers||source.releaseCalls!=(mode=="source-getter-zero"?1u:0u)||!loan->firstFailure().sourceFailure.present||loan->firstFailure().sourceFailure.code!=0)return 105;
  }else{
    if(acquired.failure.failed()||source.borrowers!=1||source.retainCalls!=1)return 106;
    ap::OriginalAccountContext context;if(loan->readOriginalContext(context).failed())return 107;
    if(context.selection.canonicalOwner!=source.selection.canonicalOwner||context.selection.deadlineMs!=source.selection.deadlineMs||context.selection.minimumHeight!=41||context.independentlyExpectedImages.parentCreator!=pins.parentCreator||context.independentlyExpectedImages.coreChild!=pins.coreChild||context.independentlyExpectedImages.nativeChild!=pins.nativeChild)return 108;
    context.selection.canonicalOwner="spoof";context.selection.deadlineMs=UINT64_MAX;context.independentlyExpectedImages.coreChild.fill(0);
    ap::GenuineAccountChannel*productive=nullptr;if(host.productive(productive).failed()||!productive)return 109;
    ap::OriginalAccountContext same;if(loan->readOriginalContext(same).failed()||same.selection.canonicalOwner!=source.selection.canonicalOwner||same.selection.deadlineMs!=source.selection.deadlineMs||same.independentlyExpectedImages.coreChild!=pins.coreChild)return 110;
    ynx::native::accountproof::OriginalAccountPurposeChild other;auth::OriginalEngineSource foreign;
    if(other.bind(loan,&foreign).local!=ap::SourceLocalFailure::InvalidChild)return 111;
    auto wrongActor=std::async(std::launch::async,[&]{return loan->current();}).get();if(wrongActor.local!=ap::SourceLocalFailure::WrongActor)return 112;
    ap::OriginalSourceParent*parent=nullptr;if(host.parent(parent).failed()||!parent||parent->originalDeadlineMs()!=source.selection.deadlineMs||parent->cancellationRequested())return 125;
    if(!host.refusesDrainWhileParentHeld())return 126;
    auto cancelled=std::async(std::launch::async,[&]{return parent->waitForCancellation(deadline());});
    if(mode=="source-changed"){
      source.selection.minimumHeight++;source.selection.deadlineMs++;
      ap::OriginalAccountContext untouched;untouched.selection.chainId="UNCHANGED";
      auto failure=loan->readOriginalContext(untouched);if(failure.local!=ap::SourceLocalFailure::ContextChanged||untouched.selection.chainId!="UNCHANGED")return 113;
      if(!cancelled.get()||!parent->cancellationRequested()||host.parentDrained(*parent).failed())return 127;
      if(host.settle().failed())return 114;
      auto done=loan->close(deadline());if(!done.complete||source.borrowers||source.releaseCalls!=1)return 115;
    }else{
      if(mode=="source-revoked")source.currentFailure={true,714};
      if(mode=="source-revoked"){auto f=loan->current();if(!f.sourceFailure.present||f.sourceFailure.code!=714)return 116;}else loan->retire();
      ap::GenuineAccountChannel*denied=nullptr;if(!host.productive(denied).failed()||denied)return 117;
      auto before=loan->close(deadline());if(before.complete||before.originalChildDrained||before.localPhysicalClosed||!before.originalParentHeld||source.borrowers!=1||source.releaseCalls)return 118;
      if(!cancelled.get()||!parent->cancellationRequested()||host.parentDrained(*parent).failed())return 128;
      if(loan->releaseClosed().local==ap::SourceLocalFailure::None)return 119;
      if(!host.cleanupOriginalFrames()||host.settle().failed())return 120;
      if(mode=="source-release-unknown")source.releaseFailure={true,0};
      auto done=loan->close(deadline());
      if(mode=="source-release-unknown"){
        if(done.complete||!done.originalChildDrained||!done.localPhysicalClosed||!done.sourceBorrowHeld||!done.failure.sourceFailure.present||done.failure.sourceFailure.code!=0||source.borrowers!=1||source.releaseCalls!=1||loan->isClosed())return 121;
        source.releaseFailure={};auto again=loan->close(deadline());
        if(again.complete||!again.sourceBorrowHeld||source.releaseCalls!=1||!loan->releaseClosed().failed())return 122;
        puts("PUBLIC_SOURCE_BORROW_HELD_PENDING_UNKNOWN_NO_RETRY_NO_FRESH_TOKEN_NOT_CLOSED");fflush(stdout);
      }else if(!done.complete||done.sourceBorrowHeld||!loan->isClosed()||source.borrowers||source.releaseCalls!=1||done.remoteCompletionKnown||done.remotePhysicalComplete)return 123;
    }
  }
  if(mode!="source-release-unknown"&&loan->releaseClosed().failed())return 124;
  printf("PUBLIC_SOURCE_ACCOUNT_%s_BOUNDARY_COMPLETE_NOT_ROOT\n",mode.c_str());fflush(stdout);sleep(1);return 0;
}
