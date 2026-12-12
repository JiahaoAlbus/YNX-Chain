#include "account_source_acquisition_private.hpp"
#ifdef YNX_NETWORK_FRESH_SCOPE_BROKER
#include "fresh_scope_broker_private.hpp"
#endif
#include <condition_variable>
#include <algorithm>
#include <array>
#include <cerrno>
#include <fcntl.h>
#include <mutex>
#include <new>
#include <poll.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <thread>
#include <unistd.h>

namespace ynx::network::accountproof {
namespace auth = ynx::auth::mobile::receipt;
namespace {
SourceOutcome local(SourceLocalFailure f) { SourceOutcome out; out.local=f; return out; }
SourceOutcome original(AuthFailure f) { SourceOutcome out; out.sourceFailure=f; return out; }
bool sameSelection(const auth::EngineSelection&a,const auth::EngineSelection&b) {
  return a.version==b.version&&a.platform==b.platform&&a.engineReference==b.engineReference&&
         a.chainId==b.chainId&&a.canonicalOwner==b.canonicalOwner&&a.sourceId==b.sourceId&&
         a.instanceId==b.instanceId&&a.minimumHeight==b.minimumHeight&&a.deadlineMs==b.deadlineMs;
}
bool selectionPresent(const auth::EngineSelection&s) {
  return s.version==1&&!s.platform.empty()&&!s.engineReference.empty()&&!s.chainId.empty()&&
         !s.canonicalOwner.empty()&&!s.sourceId.empty()&&!s.instanceId.empty()&&s.deadlineMs;
}
void be(std::vector<uint8_t>&b,uint64_t v,unsigned n){for(unsigned k=n;k;k--)b.push_back(uint8_t(v>>((k-1)*8)));}
bool originalText(const std::string&s){
  if(s.empty()||s.size()>128)return false;
  for(size_t i=0;i<s.size();){uint32_t c=uint8_t(s[i++]),minimum=0;unsigned tail=0;if(c<0x80){if(c<0x20||c==0x7f)return false;continue;}
    if(c>=0xc2&&c<=0xdf){tail=1;minimum=0x80;c&=31;}else if(c>=0xe0&&c<=0xef){tail=2;minimum=0x800;c&=15;}else if(c>=0xf0&&c<=0xf4){tail=3;minimum=0x10000;c&=7;}else return false;
    if(i+tail>s.size())return false;while(tail--){uint8_t t=uint8_t(s[i++]);if((t&0xc0)!=0x80)return false;c=(c<<6)|(t&63);}if(c<minimum||c>0x10ffff||(c>=0xd800&&c<=0xdfff)||(c>=0x80&&c<=0x9f))return false;
  }return true;
}
bool canonicalOwner(const std::string&s){return s.size()==42&&s[0]=='0'&&s[1]=='x'&&std::all_of(s.begin()+2,s.end(),[](char c){return(c>='0'&&c<='9')||(c>='a'&&c<='f');});}
std::vector<uint8_t> packet(uint8_t kind,const std::vector<uint8_t>&body){
  std::vector<uint8_t>out{'Y','N','X','S','P','A','R','1',0,1,kind,0};be(out,body.size(),4);out.insert(out.end(),body.begin(),body.end());return out;
}
}
struct SourceBoundAccountAcquisition::Impl {
  mutable std::mutex mutex;
  std::mutex parentIO;
  std::condition_variable joined;
  const std::thread::id actor=std::this_thread::get_id();
  OriginalEngineSource* const source;
  OriginalAccountPurposeChild* host=nullptr;
  OriginalAccountContext captured;
  std::unique_ptr<GenuineAccountChannel> channel;
  OriginalSourceParent* parent=nullptr;
  SourceOutcome first;
  size_t active=0;
  size_t parentWaiters=0;
  bool sourceHeld=false,ready=false,retired=false,hostDrained=false;
  bool tokenIssued=false,tokenConsumed=false,physicalClosed=false;
  bool releaseAttempted=false,closed=false;
  bool parentHeld=false,parentIssued=false;
  bool nativeCreated=false;
#ifdef YNX_NETWORK_FRESH_SCOPE_BROKER
  std::shared_ptr<freshscope::ScopeTransferDebt>scopeDebt;
#endif
  int parentFD=-1;uint64_t parentDevice=0,parentInode=0;
  bool parentCaptured=false,parentClosed=false,bindAttempted=false,bound=false;
  bool cancelAttempted=false,parentUnknown=false;
  Impl(OriginalEngineSource*s,const current4launch::Readback&r,
       const current4launch::IndependentImages&p):source(s) {
    captured.originalProcesses=r;captured.independentlyExpectedImages=p;
  }
  bool onActor()const{return actor==std::this_thread::get_id();}
  void fail(SourceOutcome f) {
    if(!first.sourceFailure.present&&f.sourceFailure.present)first.sourceFailure=f.sourceFailure;
    if(first.launchFailure==current4launch::Failure::None)first.launchFailure=f.launchFailure;
    if(first.channelFailure==Failure::None)first.channelFailure=f.channelFailure;
    if(first.parentFailure==SourceParentFailure::None)first.parentFailure=f.parentFailure;
    if(first.local==SourceLocalFailure::None)first.local=f.local;
  }
  SourceOutcome pending(SourceLocalFailure p)const{
    auto f=first;if(f.local==SourceLocalFailure::None)f.local=p;return f;
  }
  SourceDrain drain()const{return{active==0&&parentWaiters==0,hostDrained,physicalClosed,sourceHeld,parentHeld,closed,false,false,first};}
  bool sameParent()const{
    struct stat st{};return parentFD>=3&&fstat(parentFD,&st)==0&&S_ISSOCK(st.st_mode)&&uint64_t(st.st_dev)==parentDevice&&uint64_t(st.st_ino)==parentInode&&parentInode;
  }
  bool parentCurrent(Deadline until){
    int flags=fcntl(parentFD,F_GETFD),status=fcntl(parentFD,F_GETFL);
    const bool valid=nativeCreated?current4launch::detail::validateNativeCreatedScopeEndpoint(captured.originalProcesses,captured.independentlyExpectedImages,parentFD,parentDevice,parentInode,until):current4launch::detail::validateInheritedEndpoint(captured.originalProcesses,captured.independentlyExpectedImages,parentFD,parentDevice,parentInode,until);
    return sameParent()&&flags>=0&&(flags&FD_CLOEXEC)&&status>=0&&(status&O_NONBLOCK)&&valid;
  }
  SourceParentFailure writePacket(const std::vector<uint8_t>&bytes,Deadline until){
    size_t at=0;
    if(!parentCurrent(until))return SourceParentFailure::Identity;
    while(at<bytes.size()){
      if(std::chrono::steady_clock::now()>=until){if(at)parentUnknown=true;return SourceParentFailure::Deadline;}
      if(!sameParent()){if(at)parentUnknown=true;return SourceParentFailure::Endpoint;}
      int status=fcntl(parentFD,F_GETFL);if(status<0||!(status&O_NONBLOCK)){if(at)parentUnknown=true;return SourceParentFailure::Endpoint;}
#ifdef MSG_NOSIGNAL
      ssize_t n=send(parentFD,bytes.data()+at,bytes.size()-at,MSG_NOSIGNAL);
#else
      ssize_t n=send(parentFD,bytes.data()+at,bytes.size()-at,0);
#endif
      if(n>0){at+=size_t(n);continue;}if(n<0&&errno==EINTR)continue;
      if(n<0&&(errno==EAGAIN||errno==EWOULDBLOCK)){pollfd p{parentFD,POLLOUT,0};int r=poll(&p,1,20);if(r<0&&errno!=EINTR){if(at)parentUnknown=true;return SourceParentFailure::Unknown;}continue;}
      if(at)parentUnknown=true;return SourceParentFailure::Unknown;
    }
    if(!parentCurrent(until)){parentUnknown=true;return SourceParentFailure::Identity;}
    return SourceParentFailure::None;
  }
};
SourceBoundAccountAcquisition::SourceBoundAccountAcquisition(OriginalEngineSource*s,
    const current4launch::Readback&r,const current4launch::IndependentImages&p):impl_(new Impl(s,r,p)){impl_->parent=new OriginalSourceParent(*this);}
SourceBoundAccountAcquisition::~SourceBoundAccountAcquisition(){delete impl_->parent;}
#ifdef YNX_NETWORK_FRESH_SCOPE_BROKER
SourceBoundAccountAcquisition::SourceBoundAccountAcquisition(OriginalEngineSource*s,
 const current4launch::Readback&r,const current4launch::IndependentImages&p,
 const freshscope::NativeCreatorOrigin&):SourceBoundAccountAcquisition(s,r,p){impl_->nativeCreated=true;}
SourceOutcome SourceBoundAccountAcquisition::adoptFreshOriginalParent(int fd,uint64_t dev,uint64_t ino,
 std::shared_ptr<freshscope::ScopeTransferDebt>debt)noexcept{
 impl_->scopeDebt=std::move(debt);return adoptOriginalParent({fd,dev,ino});
}
#endif
void SourceBoundAccountAcquisition::recordFailure(SourceOutcome f)noexcept{
  {std::lock_guard<std::mutex>l(impl_->mutex);impl_->fail(f);impl_->retired=true;impl_->joined.notify_all();}
  bool bound;{std::lock_guard<std::mutex>io(impl_->parentIO);bound=impl_->bound;}
  cancelOriginalParent(bound&&f.sourceFailure.present?2:f.local==SourceLocalFailure::ContextChanged?3:5);
}
SourceOutcome SourceBoundAccountAcquisition::adoptOriginalParent(current4launch::OriginalLaunch::SourceParentEndpoint endpoint)noexcept{
  auto&i=*impl_;
  if(endpoint.descriptor<3){auto f=local(SourceLocalFailure::NoSourceParent);recordFailure(f);return f;}
  i.parentFD=endpoint.descriptor;i.parentDevice=endpoint.device;i.parentInode=endpoint.inode;i.parentCaptured=true;
  return{};
}
SourceOutcome SourceBoundAccountAcquisition::publishOriginalBind()noexcept{
  auto&i=*impl_;SourceOutcome outcome;
  try{
    const auto&s=i.captured.selection;
    if(!canonicalOwner(s.canonicalOwner)||!s.minimumHeight||!s.deadlineMs||s.deadlineMs>uint64_t(INT64_MAX)||!originalText(s.chainId)||!originalText(s.sourceId)||!originalText(s.instanceId))return local(SourceLocalFailure::ContextChanged);
    std::vector<uint8_t>body;be(body,i.captured.originalProcesses.generation,8);be(body,s.deadlineMs,8);be(body,s.minimumHeight,8);body.insert(body.end(),s.canonicalOwner.begin(),s.canonicalOwner.end());be(body,s.chainId.size(),2);be(body,s.sourceId.size(),2);be(body,s.instanceId.size(),2);
    for(const auto*text:{&s.chainId,&s.sourceId,&s.instanceId})body.insert(body.end(),text->begin(),text->end());
    if(body.size()>1024)return local(SourceLocalFailure::ContextChanged);
    auto bytes=packet(1,body);
    const auto wall=std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();
    const auto now=std::chrono::steady_clock::now();
    const auto remaining=wall>=0&&uint64_t(wall)<s.deadlineMs?s.deadlineMs-uint64_t(wall):0;
    const auto until=now+std::chrono::milliseconds(std::min<uint64_t>(2000,remaining)); // I/O only, original absolute deadline stays unchanged
    std::lock_guard<std::mutex>io(i.parentIO);
    if(!i.parentCaptured||i.parentClosed||i.bindAttempted||i.cancelAttempted){outcome.parentFailure=SourceParentFailure::Closed;return outcome;}
    i.bindAttempted=true;outcome.parentFailure=i.writePacket(bytes,until);
    if(outcome.parentFailure==SourceParentFailure::None)i.bound=true;
    if(i.parentUnknown&&i.sameParent())shutdown(i.parentFD,SHUT_RDWR); // no frame appended to a partial/UNKNOWN BIND
  }catch(...){outcome.local=SourceLocalFailure::Allocation;}
  return outcome;
}
void SourceBoundAccountAcquisition::cancelOriginalParent(uint32_t reason)noexcept{
  auto&i=*impl_;AuthFailure cause;
  {std::lock_guard<std::mutex>l(i.mutex);cause=i.first.sourceFailure;}
  try{
    std::vector<uint8_t>body;be(body,i.captured.originalProcesses.generation,8);be(body,cause.present?1:0,4);be(body,uint32_t(cause.code),4);be(body,reason,4);auto bytes=packet(2,body);
    std::lock_guard<std::mutex>io(i.parentIO);
    if(!i.parentCaptured||i.parentClosed||i.cancelAttempted)return;
    i.cancelAttempted=true;
    if(i.parentUnknown){if(i.sameParent())shutdown(i.parentFD,SHUT_RDWR);return;}
    auto f=i.writePacket(bytes,std::chrono::steady_clock::now()+std::chrono::seconds(1));
    if(f!=SourceParentFailure::None){std::lock_guard<std::mutex>l(i.mutex);SourceOutcome out;out.parentFailure=f;i.fail(out);if(i.sameParent())shutdown(i.parentFD,SHUT_RDWR);}
  }catch(...){std::lock_guard<std::mutex>l(i.mutex);i.fail(local(SourceLocalFailure::Allocation));}
}
bool SourceBoundAccountAcquisition::closeOriginalParent()noexcept{
  auto&i=*impl_;std::lock_guard<std::mutex>io(i.parentIO);
  if(!i.parentCaptured||i.parentClosed)return true;
  SourceParentFailure failure=SourceParentFailure::None;
  if(!i.sameParent())failure=SourceParentFailure::Endpoint;
  else{int fd=i.parentFD;i.parentFD=-1;if(::close(fd))failure=SourceParentFailure::Unknown;else i.parentClosed=true;}
  if(failure!=SourceParentFailure::None){std::lock_guard<std::mutex>l(i.mutex);SourceOutcome out;out.parentFailure=failure;i.fail(out);return false;}
  return true;
}
SourceOutcome SourceBoundAccountAcquisition::originalParentCurrent()noexcept{
  auto&i=*impl_;std::lock_guard<std::mutex>io(i.parentIO);SourceOutcome f;
  if(!i.parentCaptured||i.parentClosed||!i.bound||i.cancelAttempted||i.parentUnknown){f.parentFailure=SourceParentFailure::Closed;return f;}
  if(!i.parentCurrent(std::chrono::steady_clock::now()+std::chrono::seconds(2)))f.parentFailure=SourceParentFailure::Identity;
  return f;
}
SourceOutcome SourceBoundAccountAcquisition::initialize(std::unique_ptr<GenuineAccountChannel> channel)noexcept{
  auto&i=*impl_;i.channel=std::move(channel);
  if(!i.channel){auto f=local(SourceLocalFailure::NoChannel);recordFailure(f);return f;}
  // This is the ACTUAL Auth inventory callee, not a copied DTO/provider. Adopt
  // the successful borrow before every later selection/current failure.
  auto f=auth::retainOriginalEngineSource(i.source);
  if(f.present){auto out=original(f);recordFailure(out);return out;}
  i.sourceHeld=true;
  SourceOutcome outcome;
  try{
    f=auth::originalEngineSourceCurrent(i.source);
    if(f.present)outcome=original(f);
    auth::EngineSelection selected;
    if(!outcome.failed()){
      f=auth::readOriginalEngineSelection(i.source,selected);
      if(f.present)outcome=original(f);
    }
    if(!outcome.failed()&&!selectionPresent(selected))outcome=local(SourceLocalFailure::ContextChanged);
    if(!outcome.failed()&&!i.channel->current()){
      outcome=local(SourceLocalFailure::PhysicalPending);outcome.channelFailure=i.channel->firstFailure();
    }
    if(!outcome.failed()){
      f=auth::originalEngineSourceCurrent(i.source);if(f.present)outcome=original(f);
    }
    if(!outcome.failed()){
      i.captured.selection=std::move(selected);outcome=publishOriginalBind();
      if(!outcome.failed()){f=auth::originalEngineSourceCurrent(i.source);if(f.present)outcome=original(f);}
      if(!outcome.failed())i.ready=true;
    }
  }catch(...){outcome=local(SourceLocalFailure::Allocation);}
  if(outcome.failed())recordFailure(outcome);
  return outcome;
}
SourceOutcome SourceBoundAccountAcquisition::current()noexcept{
  OriginalAccountContext ignored;return readOriginalContext(ignored);
}
SourceOutcome SourceBoundAccountAcquisition::readOriginalContext(OriginalAccountContext&out)noexcept{
  auto&i=*impl_;
  {
    std::lock_guard<std::mutex>l(i.mutex);
    if(!i.onActor())return local(SourceLocalFailure::WrongActor);
    if(i.retired||i.closed||!i.ready||!i.sourceHeld)return i.pending(SourceLocalFailure::Retired);
    ++i.active;
  }
  SourceOutcome outcome;OriginalAccountContext copy;
  try{
    auto f=auth::originalEngineSourceCurrent(i.source);
    if(f.present)outcome=original(f);
    auth::EngineSelection selected;
    if(!outcome.failed()){
      f=auth::readOriginalEngineSelection(i.source,selected);if(f.present)outcome=original(f);
    }
    if(!outcome.failed()&&!sameSelection(selected,i.captured.selection))outcome=local(SourceLocalFailure::ContextChanged);
    if(!outcome.failed()&&!i.channel->current()){
      outcome=local(SourceLocalFailure::PhysicalPending);outcome.channelFailure=i.channel->firstFailure();
    }
    if(!outcome.failed())outcome=originalParentCurrent();
    if(!outcome.failed()){
      f=auth::originalEngineSourceCurrent(i.source);if(f.present)outcome=original(f);
    }
    if(!outcome.failed()){copy=i.captured;copy.selection=std::move(selected);}
  }catch(...){outcome=local(SourceLocalFailure::Allocation);}
  {
    std::lock_guard<std::mutex>l(i.mutex);
    if(outcome.failed()){i.fail(outcome);i.retired=true;}
    else if(i.retired||i.closed)outcome=i.pending(SourceLocalFailure::Retired);
    else{
      try{out=std::move(copy);}catch(...){outcome=local(SourceLocalFailure::Allocation);i.fail(outcome);i.retired=true;}
    }
    --i.active;i.joined.notify_all();
  }
  if(outcome.failed())cancelOriginalParent(outcome.sourceFailure.present?2:outcome.local==SourceLocalFailure::ContextChanged?3:4);
  return outcome;
}
void SourceBoundAccountAcquisition::retire()noexcept{
  {std::lock_guard<std::mutex>l(impl_->mutex);impl_->retired=true;impl_->joined.notify_all();}
  cancelOriginalParent(1);
  // Deliberately DO NOT retire/shutdown the genuine physical channel here.
}
SourceDrain SourceBoundAccountAcquisition::join(Deadline deadline)noexcept{
  auto&i=*impl_;std::unique_lock<std::mutex>l(i.mutex);
  if(!i.retired){auto d=i.drain();d.failure=i.pending(SourceLocalFailure::Retired);return d;}
  if(!i.joined.wait_until(l,deadline,[&]{return i.active==0&&i.parentWaiters==0;})){
    auto d=i.drain();d.failure=i.pending(SourceLocalFailure::Busy);return d;
  }
  return i.drain();
}
SourceDrain SourceBoundAccountAcquisition::close(Deadline deadline)noexcept{
  auto&i=*impl_;
  {std::lock_guard<std::mutex>l(i.mutex);if(!i.onActor()){auto d=i.drain();d.failure=i.pending(SourceLocalFailure::WrongActor);return d;}}
  {std::lock_guard<std::mutex>l(i.mutex);i.retired=true;i.joined.notify_all();}
  cancelOriginalParent(4);auto d=join(deadline);
  if(!d.localCallsDrained)return d;
  {
    std::lock_guard<std::mutex>l(i.mutex);
    if(!i.onActor()){d=i.drain();d.failure=i.pending(SourceLocalFailure::WrongActor);return d;}
    if(i.closed)return i.drain();
    if(i.parentHeld){d=i.drain();d.failure=i.pending(SourceLocalFailure::ParentDrainPending);return d;}
    if(!i.hostDrained){d=i.drain();d.failure=i.pending(SourceLocalFailure::ChildDrainPending);return d;}
    if(i.sourceHeld&&i.releaseAttempted){d=i.drain();d.failure=i.pending(SourceLocalFailure::SourceReleasePending);return d;}
  }
  // The same original host has now settled its real Reader/Host inventory.
  // Only then may physical local close be attempted; it is not a remote ACK.
  if(i.channel){
    auto physical=i.channel->close(deadline);
    std::lock_guard<std::mutex>l(i.mutex);
    i.physicalClosed=physical.physicalComplete;
    if(physical.first!=Failure::None){SourceOutcome f;f.channelFailure=physical.first;i.fail(f);}
  }else{
    std::lock_guard<std::mutex>l(i.mutex);i.physicalClosed=true; // no endpoint adopted
  }
  bool parentClosed=closeOriginalParent();
#ifdef YNX_NETWORK_FRESH_SCOPE_BROKER
  if(i.scopeDebt&&!i.scopeDebt->closeLocalCopies()){
   parentClosed=false;std::lock_guard<std::mutex>l(i.mutex);i.fail(local(SourceLocalFailure::FreshCopiesCloseUnknown));
  }
#endif
  {
    std::lock_guard<std::mutex>l(i.mutex);
    i.physicalClosed=i.physicalClosed&&parentClosed;
    if(!i.physicalClosed){d=i.drain();d.failure=i.pending(SourceLocalFailure::PhysicalPending);return d;}
    if(i.sourceHeld)i.releaseAttempted=true;
  }
  if(i.sourceHeld){
    auto f=auth::releaseOriginalEngineSource(i.source);
    std::lock_guard<std::mutex>l(i.mutex);
    if(f.present){i.fail(original(f));d=i.drain();d.failure=i.pending(SourceLocalFailure::SourceReleasePending);return d;}
    i.sourceHeld=false;
  }
  {std::lock_guard<std::mutex>l(i.mutex);i.closed=i.hostDrained&&i.physicalClosed&&!i.sourceHeld&&i.active==0;
#ifdef YNX_NETWORK_FRESH_SCOPE_BROKER
   if(i.closed&&i.scopeDebt)i.scopeDebt->markSourceClosed();
#endif
   return i.drain();}
}
bool SourceBoundAccountAcquisition::isClosed()const noexcept{
  std::lock_guard<std::mutex>l(impl_->mutex);return impl_->closed;
}
SourceOutcome SourceBoundAccountAcquisition::firstFailure()const noexcept{
  std::lock_guard<std::mutex>l(impl_->mutex);return impl_->first;
}
SourceOutcome SourceBoundAccountAcquisition::releaseClosed()noexcept{
  {
    std::lock_guard<std::mutex>l(impl_->mutex);
    if(!impl_->onActor())return local(SourceLocalFailure::WrongActor);
    if(!impl_->closed)return impl_->pending(SourceLocalFailure::NotClosed);
  }
  delete this;return{};
}
SourceOutcome SourceBoundAccountAcquisition::bindOriginalChild(OriginalAccountPurposeChild&host,OriginalEngineSource*source)noexcept{
  auto&i=*impl_;std::lock_guard<std::mutex>l(i.mutex);
  if(!i.onActor())return local(SourceLocalFailure::WrongActor);
  if(source!=i.source||i.closed||i.hostDrained||i.tokenIssued||(i.host&&i.host!=&host))return local(SourceLocalFailure::InvalidChild);
  i.host=&host;return{};
}
SourceOutcome SourceBoundAccountAcquisition::originalChannelForChild(OriginalAccountPurposeChild&host,OriginalEngineSource*source,GenuineAccountChannel*&out)noexcept{
  {std::lock_guard<std::mutex>l(impl_->mutex);if(impl_->host!=&host||impl_->source!=source)return local(SourceLocalFailure::InvalidChild);}
  auto f=current();if(f.failed())return f;
  std::lock_guard<std::mutex>l(impl_->mutex);
  if(impl_->retired||impl_->closed||!impl_->channel)return impl_->pending(SourceLocalFailure::Retired);
  out=impl_->channel.get();return{};
}
SourceOutcome SourceBoundAccountAcquisition::originalCleanupChannelForChild(OriginalAccountPurposeChild&host,OriginalEngineSource*source,GenuineAccountChannel*&out)noexcept{
  auto&i=*impl_;std::lock_guard<std::mutex>l(i.mutex);
  if(!i.onActor())return local(SourceLocalFailure::WrongActor);
  if(i.host!=&host||i.source!=source||i.closed||i.hostDrained)return local(SourceLocalFailure::InvalidChild);
  if(!i.channel)return i.pending(SourceLocalFailure::NoChannel);
  out=i.channel.get();return{};
}
SourceOutcome SourceBoundAccountAcquisition::originalParentForChild(OriginalAccountPurposeChild&child,OriginalEngineSource*source,OriginalSourceParent*&out)noexcept{
  {std::lock_guard<std::mutex>l(impl_->mutex);if(impl_->host!=&child||impl_->source!=source)return local(SourceLocalFailure::InvalidChild);}
  auto f=current();if(f.failed())return f;
  auto&i=*impl_;std::lock_guard<std::mutex>l(i.mutex);
  if(i.retired||i.closed||i.hostDrained||(i.parentIssued&&!i.parentHeld))return i.pending(SourceLocalFailure::InvalidParent);
  i.parentIssued=true;i.parentHeld=true;out=i.parent;return{};
}
SourceOutcome SourceBoundAccountAcquisition::completeOriginalParentBridge(OriginalAccountPurposeChild&child,OriginalSourceParent&parent)noexcept{
  auto&i=*impl_;std::lock_guard<std::mutex>l(i.mutex);
  if(!i.onActor())return local(SourceLocalFailure::WrongActor);
  if(i.host!=&child||i.parent!=&parent||!i.parentIssued||!i.parentHeld||i.closed)return local(SourceLocalFailure::InvalidParent);
  if(!i.retired||i.active||i.parentWaiters)return i.pending(SourceLocalFailure::Busy);
  i.parentHeld=false;i.joined.notify_all();return{};
}
OriginalSourceParent::OriginalSourceParent(SourceBoundAccountAcquisition&owner)noexcept:acquisition_(&owner){}
uint64_t OriginalSourceParent::originalDeadlineMs()const noexcept{
  auto&i=*acquisition_->impl_;std::lock_guard<std::mutex>l(i.mutex);return i.captured.selection.deadlineMs;
}
SourceOutcome OriginalSourceParent::current()noexcept{return acquisition_->current();}
bool OriginalSourceParent::cancellationRequested()const noexcept{
  auto&i=*acquisition_->impl_;std::lock_guard<std::mutex>l(i.mutex);return i.retired||i.closed;
}
bool OriginalSourceParent::waitForCancellation(Deadline waitLimit)noexcept{
  auto&i=*acquisition_->impl_;std::unique_lock<std::mutex>l(i.mutex);
  if(!i.parentHeld)return i.retired||i.closed;
  ++i.parentWaiters;
  const bool cancelled=i.joined.wait_until(l,waitLimit,[&]{return i.retired||i.closed;});
  --i.parentWaiters;i.joined.notify_all();return cancelled;
}
OriginalChildDrainToken::OriginalChildDrainToken(SourceBoundAccountAcquisition&acquisition,OriginalAccountPurposeChild&host)noexcept{
  auto&i=*acquisition.impl_;std::lock_guard<std::mutex>l(i.mutex);
  if(!i.onActor()||!i.retired||i.active||i.parentHeld||i.parentWaiters||i.host!=&host||i.tokenIssued||i.tokenConsumed||i.closed)return;
  i.tokenIssued=true;acquisition_=&acquisition;host_=&host;source_=i.source;valid_=true;
}
OriginalChildDrainToken::OriginalChildDrainToken(OriginalChildDrainToken&&other)noexcept
    :acquisition_(other.acquisition_),host_(other.host_),source_(other.source_),valid_(other.valid_){
  other.acquisition_=nullptr;other.host_=nullptr;other.source_=nullptr;other.valid_=false;
}
SourceOutcome SourceBoundAccountAcquisition::completeOriginalChildDrain(OriginalChildDrainToken&&token)noexcept{
  auto&i=*impl_;std::lock_guard<std::mutex>l(i.mutex);
  if(!i.onActor())return local(SourceLocalFailure::WrongActor);
  if(!token.valid_||token.acquisition_!=this||token.host_!=i.host||token.source_!=i.source||!i.tokenIssued||i.tokenConsumed||i.parentHeld||i.parentWaiters||i.closed)return local(SourceLocalFailure::InvalidDrainToken);
  token.valid_=false;i.tokenConsumed=true;i.hostDrained=true;i.retired=true;i.joined.notify_all();return{};
}
}

namespace ynx::network::current4launch {
accountproof::SourceAcquisition OriginalLaunch::acquireSourceBoundAccount(
    ynx::auth::mobile::receipt::OriginalEngineSource*source){
  using namespace accountproof;
  // Definition lives in THIS separate TU so legacy physical-only builds do
  // not acquire an Auth link requirement. Wrong-role calls consume nothing.
  if(readback().role!=Role::NativeClient){SourceOutcome f;f.local=SourceLocalFailure::WrongLaunch;return{nullptr,f};}
  SourceBoundAccountAcquisition*owner=nullptr;
  try{owner=new SourceBoundAccountAcquisition(source,readback(),independentlyExpectedImages());}
  catch(...){SourceOutcome f;f.local=SourceLocalFailure::Allocation;return{nullptr,f};}
  try{
    auto parent=takeSourceParentForAcquisition();
    auto parentFailure=owner->adoptOriginalParent(parent);if(parentFailure.failed())return{owner,parentFailure};
    auto channel=takeAccountChannelOnce();
    if(!channel){SourceOutcome f;f.local=SourceLocalFailure::NoChannel;f.launchFailure=firstFailure();owner->recordFailure(f);return{owner,f};}
    auto f=owner->initialize(std::move(channel));return{owner,f};
  }catch(...){SourceOutcome f;f.local=SourceLocalFailure::Allocation;owner->recordFailure(f);return{owner,f};}
}
}
