#include "fresh_scope_broker_private.hpp"
#include <array>
#include <algorithm>
#include <climits>
#include <atomic>
#include <cerrno>
#include <cstring>
#include <fcntl.h>
#include <mutex>
#include <poll.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <thread>
#include <unistd.h>

#ifndef YNX_NETWORK_FRESH_SCOPE_BROKER
#error "Fresh scope implementation requires its separate qualified profile"
#endif
namespace ynx::network::freshscope {
namespace {
using Deadline=current4launch::Deadline;
struct Stamp{uint64_t dev=0,ino=0;};
bool socketStamp(int fd,Stamp&out){struct stat st{};int type=0;socklen_t n=sizeof type;
 if(fd<3||fstat(fd,&st)||!S_ISSOCK(st.st_mode)||!st.st_ino||getsockopt(fd,SOL_SOCKET,SO_TYPE,&type,&n)||type!=SOCK_STREAM)return false;
 out={uint64_t(st.st_dev),uint64_t(st.st_ino)};return true;}
bool same(int fd,Stamp expected){Stamp actual;return socketStamp(fd,actual)&&actual.dev==expected.dev&&actual.ino==expected.ino;}
bool configured(int fd){int flags=fcntl(fd,F_GETFD),status=fcntl(fd,F_GETFL);return flags>=0&&(flags&FD_CLOEXEC)&&status>=0&&(status&O_NONBLOCK);}
bool closeOwned(int&fd,Stamp stamp){if(fd<0)return true;if(!same(fd,stamp))return false;int actual=fd;fd=-1;return ::close(actual)==0;}
bool configure(int fd){int f=fcntl(fd,F_GETFD),s=fcntl(fd,F_GETFL);if(f<0||s<0||fcntl(fd,F_SETFD,f|FD_CLOEXEC)||fcntl(fd,F_SETFL,s|O_NONBLOCK))return false;
#ifdef __APPLE__
 int noSignal=1;if(setsockopt(fd,SOL_SOCKET,SO_NOSIGPIPE,&noSignal,sizeof noSignal))return false;
#endif
 return true;}
struct Pair{
 int fd[2]{-1,-1};Stamp stamp[2];
 ~Pair(){for(unsigned i=0;i<2;i++)if(fd[i]>=0)(void)closeOwned(fd[i],stamp[i]);}
 bool open(){int fds[2];if(socketpair(AF_UNIX,SOCK_STREAM,0,fds))return false;fd[0]=fds[0];fd[1]=fds[1];
  for(unsigned i=0;i<2;i++)if(!socketStamp(fd[i],stamp[i])||!configure(fd[i]))return false;
  return stamp[0].ino!=stamp[1].ino;}
 int take(unsigned i){int out=fd[i];fd[i]=-1;return out;}
};
void be(std::vector<uint8_t>&b,uint64_t value,unsigned n){for(unsigned k=n;k;k--)b.push_back(uint8_t(value>>((k-1)*8)));}
uint64_t number(const uint8_t*p,unsigned n){uint64_t out=0;while(n--)out=(out<<8)|*p++;return out;}
std::vector<uint8_t>frame(uint8_t kind,const std::vector<uint8_t>&body){std::vector<uint8_t>out{'Y','N','X','S','B','K','R','1',0,1,kind,0};be(out,body.size(),4);out.insert(out.end(),body.begin(),body.end());return out;}
bool alive(Deadline d){return std::chrono::steady_clock::now()<d;}
}
struct ScopeTransferDebt::Impl{
 mutable std::mutex mutex;int fd[2];Stamp stamp[2];bool settled=false,closeUnknown=false;accountproof::SourceBoundAccountAcquisition*source=nullptr;
 Impl(int a,int p,Stamp as,Stamp ps):fd{a,p},stamp{as,ps}{}
};
ScopeTransferDebt::ScopeTransferDebt(int a,int p,uint64_t ad,uint64_t ai,uint64_t pd,uint64_t pi)
 :impl_(new Impl(a,p,{ad,ai},{pd,pi})){}
ScopeTransferDebt::~ScopeTransferDebt(){
 // The broker and original Source owner keep this shared debt until actual
 // typed settlement. Destruction only closes still-held exact local copies;
 // it never manufactures a remote Reader completion.
 (void)closeLocalCopies();
}
bool ScopeTransferDebt::closeLocalCopies()noexcept{
 std::lock_guard<std::mutex>l(impl_->mutex);if(impl_->closeUnknown)return false;
 bool ok=true;for(unsigned i=0;i<2;i++)ok=closeOwned(impl_->fd[i],impl_->stamp[i])&&ok;
 if(!ok)impl_->closeUnknown=true;return ok;
}
void ScopeTransferDebt::markSourceClosed()noexcept{std::lock_guard<std::mutex>l(impl_->mutex);impl_->settled=true;impl_->source=nullptr;}
bool ScopeTransferDebt::sourceClosed()const noexcept{std::lock_guard<std::mutex>l(impl_->mutex);return impl_->settled;}
void ScopeTransferDebt::bindSource(accountproof::SourceBoundAccountAcquisition*source)noexcept{std::lock_guard<std::mutex>l(impl_->mutex);impl_->source=source;}
void ScopeTransferDebt::retireSource()noexcept{
 accountproof::SourceBoundAccountAcquisition*source;
 {std::lock_guard<std::mutex>l(impl_->mutex);source=impl_->source;}
 // Only the original actor calls broker/child operations. No background Auth
 // query or fabricated callback/provider runs under this debt lock.
 if(source)source->retire();
}
struct FreshScopeBroker::Impl{
 mutable std::mutex mutex;const std::thread::id actor=std::this_thread::get_id();
 int fd;Stamp stamp;current4launch::Readback data;current4launch::IndependentImages pins;
 std::atomic<Failure>first{Failure::None};std::atomic<bool>retired{false},closed{false};bool active=false,ambiguousClose=false;
 uint64_t next=1;std::array<std::shared_ptr<ScopeTransferDebt>,2>debts;
 std::array<uint64_t,2>scopes{};
 std::array<uint8_t,48>reply{};size_t replyReceived=0;uint64_t awaiting=0;bool framingLost=false;
 // UNKNOWN permanently seals acquisition. One original-scope read-only QUERY
 // may recover a zero-prefix response; it must never become a retry loop.
 bool recoveryQuerySent=false,recoveryObserved=false;
 accountproof::AuthFailure receiverFailure;uint32_t reason=0;
 Impl(int f,Stamp s,const current4launch::Readback&r,const current4launch::IndependentImages&p):fd(f),stamp(s),data(r),pins(p){}
 void fail(Failure f){Failure none=Failure::None;first.compare_exchange_strong(none,f);}
 bool current(Deadline until){int flags=fcntl(fd,F_GETFD),status=fcntl(fd,F_GETFL);
  return !retired&&!closed&&first==Failure::None&&flags>=0&&(flags&FD_CLOEXEC)&&status>=0&&(status&O_NONBLOCK)&&
   current4launch::detail::validateInheritedEndpoint(data,pins,fd,stamp.dev,stamp.ino,until);}
 Failure receive(uint64_t scope,Deadline until,uint32_t&status,bool immediateOnly=false){
  if(awaiting&&awaiting!=scope)return Failure::Frame;awaiting=scope;
  while(replyReceived<reply.size()){
   if(!alive(until))return Failure::Deadline;
   if(!same(fd,stamp)||!configured(fd))return Failure::Custody;
   alignas(cmsghdr) std::array<unsigned char,CMSG_SPACE(sizeof(int)*4)>control{};iovec iov{reply.data()+replyReceived,reply.size()-replyReceived};msghdr message{};message.msg_iov=&iov;message.msg_iovlen=1;message.msg_control=control.data();message.msg_controllen=control.size();
   ssize_t n=recvmsg(fd,&message,0);
   if(n<0&&errno==EINTR)continue;
   if(n<0&&(errno==EAGAIN||errno==EWOULDBLOCK)){if(immediateOnly)return Failure::Deadline;pollfd p{fd,POLLIN,0};::poll(&p,1,20);continue;}
   if(n<=0)return Failure::Unknown;
   bool ancillary=false;
   for(cmsghdr*c=CMSG_FIRSTHDR(&message);c;c=CMSG_NXTHDR(&message,c)){
    ancillary=true;if(c->cmsg_level==SOL_SOCKET&&c->cmsg_type==SCM_RIGHTS&&c->cmsg_len>=CMSG_LEN(0)){
     size_t count=(c->cmsg_len-CMSG_LEN(0))/sizeof(int);auto*fds=reinterpret_cast<int*>(CMSG_DATA(c));for(size_t k=0;k<count;k++)::close(fds[k]);
    }
   }
   if(ancillary||(message.msg_flags&(MSG_CTRUNC|MSG_TRUNC)))return Failure::Frame;
   replyReceived+=size_t(n);
  }
  if(memcmp(reply.data(),"YNXSBKR1",8)||number(reply.data()+8,2)!=1||reply[10]!=2||reply[11]||number(reply.data()+12,4)!=32||number(reply.data()+16,8)!=data.generation||number(reply.data()+24,8)!=scope)return Failure::Frame;
  status=uint32_t(number(reply.data()+32,4));const uint32_t present=uint32_t(number(reply.data()+36,4));
  if(status<1||status>5||present>1||number(reply.data()+44,4)>10)return Failure::Frame;
  // Presence/code remains original DATA for the receiver's actual status. A
  // status response is never interpreted as a Source/Root or SDK CLOSED ACK.
  if(!present&&number(reply.data()+40,4))return Failure::Frame;
  if(!current4launch::detail::validateInheritedEndpoint(data,pins,fd,stamp.dev,stamp.ino,until))return Failure::Identity;
  const uint32_t rawCode=uint32_t(number(reply.data()+40,4));const int64_t signedCode=rawCode<=uint32_t(INT32_MAX)?int64_t(rawCode):int64_t(rawCode)-(int64_t(1)<<32);
  receiverFailure={present!=0,int32_t(signedCode)};reason=uint32_t(number(reply.data()+44,4));
  replyReceived=0;awaiting=0;
  return Failure::None;
 }
};
FreshScopeBroker::FreshScopeBroker(int fd,uint64_t dev,uint64_t ino,const current4launch::Readback&data,const current4launch::IndependentImages&pins)
 :impl_(new Impl(fd,{dev,ino},data,pins)){}
FreshScopeBroker::~FreshScopeBroker(){(void)close();}
bool FreshScopeBroker::current()noexcept{auto&i=*impl_;std::lock_guard<std::mutex>l(i.mutex);return i.actor==std::this_thread::get_id()&&i.current(std::chrono::steady_clock::now()+std::chrono::seconds(2));}
void FreshScopeBroker::retire()noexcept{
 auto&i=*impl_;std::array<std::shared_ptr<ScopeTransferDebt>,2>held;
 {std::lock_guard<std::mutex>l(i.mutex);i.retired=true;if(i.actor!=std::this_thread::get_id())return;held=i.debts;}
 for(const auto&debt:held)if(debt)debt->retireSource();
}
bool FreshScopeBroker::localScopesDrained()const noexcept{
 auto&i=*impl_;std::lock_guard<std::mutex>l(i.mutex);if(i.active)return false;
 for(const auto&debt:i.debts)if(debt&&!debt->sourceClosed())return false;return true;
}
Drain FreshScopeBroker::close()noexcept{
 auto&i=*impl_;if(i.actor!=std::this_thread::get_id())return{false,false,Failure::WrongActor};
 retire();std::lock_guard<std::mutex>l(i.mutex);
 if(i.active)return{false,false,i.first.load()};
 for(const auto&debt:i.debts)if(debt&&!debt->sourceClosed())return{false,false,i.first.load()};
 if(!i.closed){if(!closeOwned(i.fd,i.stamp)){i.ambiguousClose=true;i.fail(Failure::CloseUnknown);}else i.closed=true;}
 return{i.closed&&!i.ambiguousClose,false,i.first.load()};
}
Acquisition FreshScopeBroker::acquire(accountproof::OriginalEngineSource*source)noexcept{
 auto&i=*impl_;Acquisition out;size_t slot=2;
 {
  std::lock_guard<std::mutex>l(i.mutex);
  if(i.actor!=std::this_thread::get_id()){out.failure=Failure::WrongActor;return out;}
  if(i.active){out.failure=Failure::Busy;return out;}
  if(!i.current(std::chrono::steady_clock::now()+std::chrono::seconds(2))){out.failure=i.first==Failure::None?Failure::Identity:i.first.load();return out;}
  for(size_t k=0;k<2;k++)if(!i.debts[k]||i.debts[k]->sourceClosed()){slot=k;break;}
  if(slot==2||i.next==UINT64_MAX){out.failure=Failure::Busy;return out;}i.active=true;
 }
 Pair account,parent;std::shared_ptr<ScopeTransferDebt>debt;
 try{
  if(!account.open()||!parent.open()){out.failure=Failure::Allocation;}
  else{
   // Strong origin is created ONLY after the independent inherited broker was
   // qualified above, before Auth productive Source BIND is attempted.
   NativeCreatorOrigin origin;
   out.account.owner=new accountproof::SourceBoundAccountAcquisition(source,i.data,i.pins,origin);
   debt=std::shared_ptr<ScopeTransferDebt>(new ScopeTransferDebt(account.fd[1],parent.fd[1],account.stamp[1].dev,account.stamp[1].ino,parent.stamp[1].dev,parent.stamp[1].ino));account.take(1);parent.take(1);
   debt->bindSource(out.account.owner);
   {std::lock_guard<std::mutex>l(i.mutex);i.debts[slot]=debt;i.scopes[slot]=0;}
   out.account.failure=out.account.owner->adoptFreshOriginalParent(parent.fd[0],parent.stamp[0].dev,parent.stamp[0].ino,debt);parent.take(0);
   auto channel=std::unique_ptr<accountproof::GenuineAccountChannel>(new accountproof::GenuineAccountChannel(account.fd[0],account.stamp[0].dev,account.stamp[0].ino,i.data,i.pins,origin));account.take(0);
   if(!out.account.failure.failed())out.account.failure=out.account.owner->initialize(std::move(channel));
   if(!out.account.failure.failed()){
    out.scope=i.next++;{std::lock_guard<std::mutex>l(i.mutex);i.scopes[slot]=out.scope;}
    std::vector<uint8_t>body;be(body,i.data.generation,8);be(body,out.scope,8);be(body,account.stamp[1].dev,8);be(body,account.stamp[1].ino,8);be(body,parent.stamp[1].dev,8);be(body,parent.stamp[1].ino,8);auto offer=frame(1,body);
    const auto until=std::chrono::steady_clock::now()+std::chrono::seconds(2);
    alignas(cmsghdr) std::array<unsigned char,CMSG_SPACE(sizeof(int)*2)>control{};msghdr message{};iovec data{offer.data(),offer.size()};message.msg_iov=&data;message.msg_iovlen=1;message.msg_control=control.data();message.msg_controllen=control.size();auto*c=CMSG_FIRSTHDR(&message);c->cmsg_level=SOL_SOCKET;c->cmsg_type=SCM_RIGHTS;c->cmsg_len=CMSG_LEN(sizeof(int)*2);int fds[2]{debt->impl_->fd[0],debt->impl_->fd[1]};memcpy(CMSG_DATA(c),fds,sizeof fds);
    ssize_t sent=-1;
    while(alive(until)){
     if(!i.current(until)){out.failure=Failure::Identity;break;}
#ifdef MSG_NOSIGNAL
     sent=sendmsg(i.fd,&message,MSG_NOSIGNAL);
#else
     sent=sendmsg(i.fd,&message,0);
#endif
     if(sent<0&&errno==EINTR)continue;
     if(sent<0&&(errno==EAGAIN||errno==EWOULDBLOCK)){pollfd p{i.fd,POLLOUT,0};::poll(&p,1,20);continue;}break;
    }
    if(sent!=ssize_t(offer.size())){out.unknown=sent>0;out.failure=out.failure==Failure::None?(alive(until)?Failure::Unknown:Failure::Deadline):out.failure;i.framingLost=true;}
    else{
     uint32_t status=0;out.failure=i.receive(out.scope,until,status);
     if(out.failure!=Failure::None){out.unknown=true;}
     else if(status==1||status==2||status==3||status==5){
      out.status=status;out.reason=i.reason;out.receiverFailure=i.receiverFailure;
      // Even LOCAL_OWNED is not a drain token. Keep both original Core copies
      // in the SAME Source debt until its actual typed child cleanup closes it.
      if(status==3||status==5||i.receiverFailure.present)out.failure=Failure::Rejected;
     }else{out.status=status;out.reason=i.reason;out.receiverFailure=i.receiverFailure;out.failure=Failure::Unknown;out.unknown=true;}
    }
   }
  }
 }catch(...){out.failure=Failure::Allocation;}
 if(out.failure==Failure::None&&!out.account.failure.failed()&&out.account.owner)out.account.failure=out.account.owner->current();
 if(out.failure!=Failure::None&&out.account.owner)out.account.owner->retire();
 {
  std::lock_guard<std::mutex>l(i.mutex);i.active=false;
  if(out.failure!=Failure::None&&out.scope){i.fail(out.failure);i.retired=true;if((i.framingLost||out.failure==Failure::Frame)&&same(i.fd,i.stamp)){i.framingLost=true;shutdown(i.fd,SHUT_RDWR);}}
 }
 return out;
}
QueryResult FreshScopeBroker::query(uint64_t scope)noexcept{
 // No resend/reconnect: same held broker and previously issued scope only.
 auto&i=*impl_;std::lock_guard<std::mutex>l(i.mutex);
 QueryResult out;out.scope=scope;
 if(i.actor!=std::this_thread::get_id()){out.failure=Failure::WrongActor;return out;}
 if(!scope||scope>=i.next){out.failure=Failure::Frame;return out;}
 if(i.active||i.closed||i.framingLost){out.failure=Failure::Unknown;return out;}
 auto until=std::chrono::steady_clock::now()+std::chrono::seconds(2);
 if(!configured(i.fd)||!current4launch::detail::validateInheritedEndpoint(i.data,i.pins,i.fd,i.stamp.dev,i.stamp.ino,until)){out.failure=Failure::Identity;return out;}
 const bool recovering=i.retired||i.first!=Failure::None;
 if(recovering&&i.recoveryObserved){out.failure=Failure::Unknown;return out;}
 if(i.awaiting&&!i.replyReceived&&!i.recoveryQuerySent){
  // Prefer an already queued original RESULT. EAGAIN with zero bytes is the
  // only state that permits the one read-only recovery QUERY below.
  out.failure=i.receive(scope,until,out.status,true);
  if(out.failure!=Failure::Deadline){
   out.reason=i.reason;out.receiverFailure=i.receiverFailure;
   if(recovering&&out.failure==Failure::None)i.recoveryObserved=true;return out;
  }
 }
 // A partial frame continues on this exact stream without appending a QUERY.
 // With no prefix, one QUERY can recover an entirely omitted RESULT. A late
 // original RESULT may precede its response, but acquisition stays sealed and
 // no second QUERY/new scope can consume that trailing frame as a new reply.
 if(i.awaiting&&(i.replyReceived||i.recoveryQuerySent)){
  out.failure=i.receive(scope,until,out.status);out.reason=i.reason;out.receiverFailure=i.receiverFailure;
  if(recovering&&out.failure==Failure::None)i.recoveryObserved=true;return out;
 }
 std::vector<uint8_t>body;be(body,i.data.generation,8);be(body,scope,8);auto bytes=frame(3,body);
#ifdef MSG_NOSIGNAL
 ssize_t n=send(i.fd,bytes.data(),bytes.size(),MSG_NOSIGNAL);
#else
 ssize_t n=send(i.fd,bytes.data(),bytes.size(),0);
#endif
 if(n!=ssize_t(bytes.size())){i.fail(Failure::Unknown);i.retired=true;i.framingLost=true;out.failure=Failure::Unknown;return out;}
 i.recoveryQuerySent=true;
 out.failure=i.receive(scope,until,out.status);out.reason=i.reason;out.receiverFailure=i.receiverFailure;
 if(out.failure!=Failure::None){i.fail(out.failure);i.retired=true;}
 else if(recovering)i.recoveryObserved=true;
 else i.recoveryQuerySent=false;
 return out;
}
struct OriginalFreshStopControl::Impl{
 std::mutex mutex;const std::thread::id actor=std::this_thread::get_id();
 int fd;Stamp stamp;current4launch::Readback data;current4launch::IndependentImages pins;
 std::array<uint8_t,32>request{};size_t received=0;uint64_t nonce=0;
 Failure first=Failure::None;bool requested=false,ackAttempted=false,acked=false,closed=false,closeUnknown=false;
 Impl(int f,Stamp s,const current4launch::Readback&r,const current4launch::IndependentImages&p):fd(f),stamp(s),data(r),pins(p){}
 bool current(Deadline until){return configured(fd)&&current4launch::detail::validateParentControlEndpoint(data,pins,fd,stamp.dev,stamp.ino,until);}
 void fail(Failure f){if(first==Failure::None)first=f;}
};
OriginalFreshStopControl::OriginalFreshStopControl(int fd,uint64_t dev,uint64_t ino,const current4launch::Readback&data,const current4launch::IndependentImages&pins)
 :impl_(new Impl(fd,{dev,ino},data,pins)){}
OriginalFreshStopControl::~OriginalFreshStopControl(){(void)close();}
StopObservation OriginalFreshStopControl::poll(Deadline until)noexcept{
 auto&i=*impl_;std::lock_guard<std::mutex>l(i.mutex);
 if(i.actor!=std::this_thread::get_id())return{false,Failure::WrongActor,0};
 if(i.first!=Failure::None||i.closed)return{i.requested,i.first==Failure::None?Failure::Retired:i.first,i.nonce};
 if(i.requested)return{true,Failure::None,i.nonce};
 // Idle observation grants no Source or packet authority. Check local held
 // custody, then wait for data/EOF before reading and hashing three images.
 // Every actual receive and acknowledgement retains the original full peer,
 // process/image/current checks below. Partial frames keep their same cursor.
 if(!same(i.fd,i.stamp)||!configured(i.fd)){i.fail(Failure::Custody);return{false,i.first,0};}
 for(;;){
  const auto left=std::chrono::duration_cast<std::chrono::milliseconds>(until-std::chrono::steady_clock::now()).count();
  const int wait=left<0?0:int(std::min<int64_t>(left+1,INT_MAX));
  pollfd ready{i.fd,POLLIN,0};const int result=::poll(&ready,1,wait);
  if(result<0&&errno==EINTR){if(!alive(until))return{false,Failure::None,0};continue;}
  if(result<0||(ready.revents&POLLNVAL)){i.fail(Failure::Custody);return{false,i.first,0};}
  if(!result)return{false,Failure::None,0};
  break;
 }
 if(!same(i.fd,i.stamp)||!configured(i.fd)){i.fail(Failure::Custody);return{false,i.first,0};}
 if(!i.current(std::chrono::steady_clock::now()+std::chrono::seconds(2))){i.fail(Failure::Identity);return{false,i.first,0};}
 // Independent image hashing can exceed a caller's short LOCAL poll budget.
 // Always attempt ONE nonblocking receive after successful custody checks;
 // otherwise repeated short polls can starve an already queued STOP forever.
 // An exhausted budget permits no waiting and never renews a Source window.
 bool firstReadAttempt=true;
 while(i.received<i.request.size()&&(firstReadAttempt||alive(until))){
  firstReadAttempt=false;
  if(!same(i.fd,i.stamp)||!configured(i.fd)){i.fail(Failure::Custody);break;}
  alignas(cmsghdr) std::array<unsigned char,CMSG_SPACE(sizeof(int)*4)>control{};iovec data{i.request.data()+i.received,i.request.size()-i.received};msghdr message{};message.msg_iov=&data;message.msg_iovlen=1;message.msg_control=control.data();message.msg_controllen=control.size();
  ssize_t n=recvmsg(i.fd,&message,0);bool ancillary=false;
  if(n>0){for(cmsghdr*c=CMSG_FIRSTHDR(&message);c;c=CMSG_NXTHDR(&message,c)){
    ancillary=true;if(c->cmsg_level==SOL_SOCKET&&c->cmsg_type==SCM_RIGHTS&&c->cmsg_len>=CMSG_LEN(0)){auto*fds=reinterpret_cast<int*>(CMSG_DATA(c));size_t count=(c->cmsg_len-CMSG_LEN(0))/sizeof(int);for(size_t k=0;k<count;k++)::close(fds[k]);}
   }
   if(ancillary||(message.msg_flags&(MSG_CTRUNC|MSG_TRUNC))){i.fail(Failure::Frame);break;}
  }
  if(n>0){i.received+=size_t(n);continue;}
  if(n<0&&errno==EINTR)continue;
  if(n<0&&(errno==EAGAIN||errno==EWOULDBLOCK)){if(!alive(until))break;pollfd p{i.fd,POLLIN,0};::poll(&p,1,10);continue;}
  i.fail(Failure::Unknown);break;
 }
 if(i.received==i.request.size()){
  const auto*r=i.request.data();i.nonce=number(r+24,8);
  if(memcmp(r,"YNXSDRN1",8)||number(r+8,2)!=1||r[10]!=1||r[11]||number(r+12,4)!=16||number(r+16,8)!=i.data.generation||!i.nonce)i.fail(Failure::Frame);
  else if(!i.current(std::chrono::steady_clock::now()+std::chrono::seconds(2)))i.fail(Failure::Identity);
  else i.requested=true;
 }
 return{i.requested,i.first,i.nonce};
}
Failure OriginalFreshStopControl::acknowledge(const FreshScopeBroker&broker,accountproof::AuthFailure sourceFailure)noexcept{
 auto&i=*impl_;std::lock_guard<std::mutex>l(i.mutex);
 if(i.actor!=std::this_thread::get_id())return Failure::WrongActor;
 if(i.acked)return Failure::None;
 if(i.first!=Failure::None||i.closed||!i.requested||i.ackAttempted)return i.first==Failure::None?Failure::Retired:i.first;
 if(!broker.localScopesDrained())return Failure::Busy;
 const auto until=std::chrono::steady_clock::now()+std::chrono::seconds(2);
 if(!i.current(until)){i.fail(Failure::Identity);return i.first;}
 std::vector<uint8_t>body;be(body,i.data.generation,8);be(body,i.nonce,8);be(body,1,4);be(body,0,4);be(body,0,4);be(body,sourceFailure.present?1:0,4);be(body,uint32_t(sourceFailure.code),4);be(body,0,4);
 std::vector<uint8_t>bytes{'Y','N','X','S','D','R','N','1',0,1,2,0};be(bytes,body.size(),4);bytes.insert(bytes.end(),body.begin(),body.end());
 i.ackAttempted=true;ssize_t n=-1;
 while(alive(until)){
  if(!same(i.fd,i.stamp)||!configured(i.fd)){i.fail(Failure::Custody);return i.first;}
#ifdef MSG_NOSIGNAL
  n=send(i.fd,bytes.data(),bytes.size(),MSG_NOSIGNAL);
#else
  n=send(i.fd,bytes.data(),bytes.size(),0);
#endif
  if(n<0&&errno==EINTR)continue;if(n<0&&(errno==EAGAIN||errno==EWOULDBLOCK)){pollfd p{i.fd,POLLOUT,0};::poll(&p,1,10);continue;}break;
 }
 if(n!=ssize_t(bytes.size())){i.fail(Failure::Unknown);return i.first;}
 // A full ACK authorizes the original Go owner to interrupt Core immediately.
 // Requiring Core to remain alive after that send creates a normal-stop race.
 // Source/Reader/loan debt was proven settled BEFORE send; after it we check
 // only our unchanged owned control endpoint. The original Go receiver still
 // verifies its held Native identity before/after receiving this exact ACK.
 if(!same(i.fd,i.stamp)||!configured(i.fd)){i.fail(Failure::Custody);return i.first;}
 i.acked=true;return Failure::None;
}
Drain OriginalFreshStopControl::close()noexcept{
 auto&i=*impl_;std::lock_guard<std::mutex>l(i.mutex);
 if(i.actor!=std::this_thread::get_id())return{false,false,Failure::WrongActor};
 if(i.requested&&!i.acked)return{false,false,i.first};
 if(!i.closed){if(closeOwned(i.fd,i.stamp))i.closed=true;else{i.closeUnknown=true;i.fail(Failure::CloseUnknown);}}
 return{i.closed&&!i.closeUnknown,false,i.first};
}
}
namespace ynx::network::current4launch {
std::unique_ptr<freshscope::FreshScopeBroker> OriginalLaunch::takeFreshScopeBrokerOnce(){
 // Allocate all throwing state BEFORE consuming custody from the original
 // launch. An allocation failure cannot lose an already transferred raw FD.
 auto out=std::unique_ptr<freshscope::FreshScopeBroker>(new freshscope::FreshScopeBroker(-1,0,0,readback(),independentlyExpectedImages()));
 auto endpoint=takeFreshBrokerEndpoint();if(endpoint.descriptor<3)return nullptr;
 out->impl_->fd=endpoint.descriptor;out->impl_->stamp={endpoint.device,endpoint.inode};return out;
}
std::unique_ptr<freshscope::OriginalFreshStopControl> OriginalLaunch::takeFreshStopControlOnce(){
 auto out=std::unique_ptr<freshscope::OriginalFreshStopControl>(new freshscope::OriginalFreshStopControl(-1,0,0,readback(),independentlyExpectedImages()));
 auto endpoint=takeFreshStopEndpoint();if(endpoint.descriptor<3)return nullptr;
 out->impl_->fd=endpoint.descriptor;out->impl_->stamp={endpoint.device,endpoint.inode};return out;
}
}
