#include "current4_launch_private.hpp"
#include "account_proof_channel_private.hpp"
#include <algorithm>
#include <atomic>
#include <cerrno>
#include <climits>
#include <cstring>
#include <fcntl.h>
#include <fstream>
#include <mutex>
#include <poll.h>
#include <sstream>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>
#include <vector>
#ifdef __APPLE__
#include <CommonCrypto/CommonDigest.h>
#include <libproc.h>
#include <sys/proc_info.h>
#else
#include <openssl/evp.h>
#endif

namespace ynx::network::current4launch {
namespace {
std::atomic<bool> entered{false};
bool alive(Deadline d) { return std::chrono::steady_clock::now()<d; }
bool nonzero(const std::array<uint8_t,32>&p){return std::any_of(p.begin(),p.end(),[](uint8_t b){return b!=0;});}
bool text(const std::string&s,size_t max){
 if(s.empty()||s.size()>max)return false;
 for(size_t i=0;i<s.size();){unsigned char c=s[i++];if(c<32||c==127)return false;if(c<128)continue;
 unsigned count;uint32_t value,min;if(c>=0xc2&&c<=0xdf){count=1;value=c&31;min=0x80;}else if(c>=0xe0&&c<=0xef){count=2;value=c&15;min=0x800;}else if(c>=0xf0&&c<=0xf4){count=3;value=c&7;min=0x10000;}else return false;
 if(i+count>s.size())return false;while(count--){unsigned char b=s[i++];if((b&0xc0)!=0x80)return false;value=(value<<6)|(b&63);}if(value<min||value>0x10ffff||(value>=0xd800&&value<=0xdfff)||(value>=0x80&&value<=0x9f))return false;
 }return true;
}
bool absolute(const std::string&s){if(!text(s,4096)||s[0]!='/'||s.find("//")!=std::string::npos)return false;std::istringstream in(s);std::string p;while(std::getline(in,p,'/'))if(p=="."||p=="..")return false;return s.size()>1&&s.back()!='/';}
uint64_t number(const uint8_t*p,unsigned n){uint64_t v=0;while(n--)v=(v<<8)|*p++;return v;}
bool exactRead(uint8_t*p,size_t n,Deadline d){while(n){if(!alive(d))return false;auto ms=std::chrono::duration_cast<std::chrono::milliseconds>(d-std::chrono::steady_clock::now()).count();pollfd f{STDIN_FILENO,POLLIN,0};int r=poll(&f,1,int(std::min<int64_t>(INT_MAX,std::max<int64_t>(1,ms))));if(r<0&&errno==EINTR)continue;if(r<=0||f.revents&POLLNVAL)return false;ssize_t k=read(STDIN_FILENO,p,n);if(k<0&&(errno==EINTR||errno==EAGAIN||errno==EWOULDBLOCK))continue;if(k<=0)return false;p+=k;n-=size_t(k);}return true;}
bool exactEnd(Deadline d){while(alive(d)){auto ms=std::chrono::duration_cast<std::chrono::milliseconds>(d-std::chrono::steady_clock::now()).count();pollfd f{STDIN_FILENO,POLLIN,0};int r=poll(&f,1,int(std::min<int64_t>(INT_MAX,std::max<int64_t>(1,ms))));if(r<0&&errno==EINTR)continue;if(r<=0)return false;uint8_t b;ssize_t n=read(STDIN_FILENO,&b,1);if(n<0&&(errno==EINTR||errno==EAGAIN))continue;return n==0;}return false;}
bool identity(const std::vector<uint8_t>&b,size_t&at,ProcessIdentity&v){
 if(b.size()-at<44)return false;v.pid=uint32_t(number(&b[at],4));v.uid=uint32_t(number(&b[at+4],4));size_t a=number(&b[at+8],2),p=number(&b[at+10],2);std::copy_n(b.begin()+at+12,32,v.imageSHA256.begin());at+=44;
 if(v.pid==0||v.pid>INT_MAX||a==0||a>160||p==0||p>4096||a+p>b.size()-at||!nonzero(v.imageSHA256))return false;
 v.startIdentity.assign(reinterpret_cast<const char*>(&b[at]),a);at+=a;v.imagePath.assign(reinterpret_cast<const char*>(&b[at]),p);at+=p;return text(v.startIdentity,160)&&absolute(v.imagePath);
}
struct Observation{uint32_t pid=0,uid=0,parent=0;std::string start,path,openPath;};
bool observe(uint32_t pid,Observation&v){
 v.pid=pid;
#ifdef __APPLE__
 proc_bsdinfo info{};char path[PROC_PIDPATHINFO_MAXSIZE]{};
 if(proc_pidinfo(int(pid),PROC_PIDTBSDINFO,0,&info,sizeof info)!=sizeof info||info.pbi_pid!=pid||proc_pidpath(int(pid),path,sizeof path)<=0)return false;
 v.uid=info.pbi_uid;v.parent=info.pbi_ppid;v.path=path;v.openPath=v.path;v.start="darwin:"+std::to_string(info.pbi_start_tvsec)+":"+std::to_string(info.pbi_start_tvusec);
#else
 std::string base="/proc/"+std::to_string(pid);struct stat st{};if(stat(base.c_str(),&st))return false;v.uid=st.st_uid;
 std::ifstream f(base+"/stat");std::string s;std::getline(f,s);auto end=s.rfind(')');if(s.size()>16384||end==std::string::npos)return false;std::istringstream fields(s.substr(end+1));std::string part,ticks;for(int i=0;i<20;i++){if(!(fields>>part))return false;if(i==1){try{size_t used=0;auto value=std::stoul(part,&used);if(used!=part.size()||value>INT_MAX)return false;v.parent=uint32_t(value);}catch(...){return false;}}if(i==19)ticks=part;}
 if(ticks.empty()||ticks.find_first_not_of("0123456789")!=std::string::npos||ticks=="0")return false;std::ifstream boot("/proc/sys/kernel/random/boot_id");std::string bootID;std::getline(boot,bootID);if(bootID.empty()||bootID.size()>80)return false;
 char path[4097]{};ssize_t n=readlink((base+"/exe").c_str(),path,4096);if(n<=0||n==4096)return false;v.path.assign(path,size_t(n));if(v.path.find(" (deleted)")!=std::string::npos)return false;v.openPath=base+"/exe";v.start="linux:"+bootID+":"+ticks;
#endif
 return absolute(v.path)&&text(v.start,160);
}
bool same(const Observation&a,const Observation&b){return a.pid==b.pid&&a.uid==b.uid&&a.parent==b.parent&&a.start==b.start&&a.path==b.path&&a.openPath==b.openPath;}
bool check(const ProcessIdentity&v,const std::array<uint8_t,32>&expected,Deadline d,uint32_t parent=0){
 if(v.imageSHA256!=expected)return false;Observation before,after;if(!observe(v.pid,before)||before.uid!=v.uid||before.start!=v.startIdentity||before.path!=v.imagePath||(parent&&before.parent!=parent))return false;
 int fd=open(before.openPath.c_str(),O_RDONLY|O_CLOEXEC);if(fd<0)return false;struct stat st{},named{};bool ok=fstat(fd,&st)==0&&S_ISREG(st.st_mode)&&st.st_size>0&&st.st_size<=512LL*1024*1024;
 std::array<uint8_t,32> sum{};uint8_t buf[65536];uint64_t total=0;
#ifdef __APPLE__
 CC_SHA256_CTX hash;CC_SHA256_Init(&hash);
#else
 EVP_MD_CTX*hash=EVP_MD_CTX_new();if(!hash)ok=false;else if(EVP_DigestInit_ex(hash,EVP_sha256(),nullptr)!=1)ok=false;
#endif
 while(ok){if(!alive(d)){ok=false;break;}ssize_t n=read(fd,buf,sizeof buf);if(n<0&&errno==EINTR)continue;if(n<0){ok=false;break;}if(!n)break;total+=uint64_t(n);if(total>512ULL*1024*1024){ok=false;break;}
#ifdef __APPLE__
 CC_SHA256_Update(&hash,buf,CC_LONG(n));
#else
 if(EVP_DigestUpdate(hash,buf,size_t(n))!=1)ok=false;
#endif
 }
#ifdef __APPLE__
 CC_SHA256_Final(sum.data(),&hash);
#else
 unsigned size=0;if(hash){if(EVP_DigestFinal_ex(hash,sum.data(),&size)!=1||size!=32)ok=false;EVP_MD_CTX_free(hash);}
#endif
 if(!observe(v.pid,after)||!same(before,after)||stat(after.openPath.c_str(),&named)||st.st_dev!=named.st_dev||st.st_ino!=named.st_ino||st.st_size!=named.st_size||st.st_mtime!=named.st_mtime||total!=uint64_t(st.st_size)||sum!=expected)ok=false;
 close(fd);return ok&&alive(d);
}
bool socket(int fd,uint64_t dev,uint64_t ino,const ProcessIdentity&creator,const ProcessIdentity&opposite){
 struct stat st{};if(fstat(fd,&st)||!S_ISSOCK(st.st_mode)||uint64_t(st.st_dev)!=dev||uint64_t(st.st_ino)!=ino||ino==0)return false;
 sockaddr_un l{},p{};socklen_t ln=sizeof l,pn=sizeof p;int type=0;socklen_t tn=sizeof type;
 if(getsockname(fd,reinterpret_cast<sockaddr*>(&l),&ln)||getpeername(fd,reinterpret_cast<sockaddr*>(&p),&pn)||l.sun_family!=AF_UNIX||p.sun_family!=AF_UNIX||getsockopt(fd,SOL_SOCKET,SO_TYPE,&type,&tn)||type!=SOCK_STREAM)return false;
#ifdef __APPLE__
 xucred cred{};socklen_t cn=sizeof cred;int pid=0;socklen_t sz=sizeof pid;if(getsockopt(fd,SOL_LOCAL,LOCAL_PEERCRED,&cred,&cn)||getsockopt(fd,SOL_LOCAL,LOCAL_PEERPID,&pid,&sz)||cred.cr_uid!=creator.uid||(pid!=int(creator.pid)&&(pid!=int(opposite.pid)||cred.cr_uid!=opposite.uid)))return false;
#else
 ucred cred{};socklen_t cn=sizeof cred;if(getsockopt(fd,SOL_SOCKET,SO_PEERCRED,&cred,&cn)||cred.uid!=creator.uid||(cred.pid!=int(creator.pid)&&(cred.pid!=int(opposite.pid)||cred.uid!=opposite.uid)))return false;
#endif
 return true;
}
}
struct OriginalLaunch::Impl {
 mutable std::mutex mutex;Readback data;IndependentImages pins;int fd=-1,borrowed=-1,accountFD=-1,sourceFD=-1,brokerFD=-1,stopFD=-1;uint64_t device=0,inode=0,accountDevice=0,accountInode=0,sourceDevice=0,sourceInode=0,brokerDevice=0,brokerInode=0,stopDevice=0,stopInode=0;Failure first=Failure::None;bool transferred=false,accountTransferred=false,sourceTransferred=false,brokerTransferred=false,stopTransferred=false,retired=false,unknownClose=false;
 void fail(Failure f){if(first==Failure::None)first=f;}
 bool current(){if(retired||first!=Failure::None)return false;auto deadline=std::chrono::steady_clock::now()+std::chrono::seconds(2);
 if(data.parentCreator.pid!=uint32_t(getppid())||data.parentCreator.uid!=uint32_t(geteuid())||(data.role==Role::CoreProducer?data.coreChild.pid:data.nativeChild.pid)!=uint32_t(getpid())||!socket(transferred?borrowed:fd,device,inode,data.parentCreator,data.role==Role::CoreProducer?data.nativeChild:data.coreChild)){fail(Failure::Process);return false;}
 if(!check(data.parentCreator,pins.parentCreator,deadline)||!check(data.coreChild,pins.coreChild,deadline,data.parentCreator.pid)||!check(data.nativeChild,pins.nativeChild,deadline,data.parentCreator.pid)){fail(Failure::IndependentImage);return false;}return true;}
};
OriginalLaunch::OriginalLaunch(std::unique_ptr<Impl>i):impl_(std::move(i)){}
OriginalLaunch::~OriginalLaunch(){closeLocal();}
const Readback&OriginalLaunch::readback()const{return impl_->data;}
IndependentImages OriginalLaunch::independentlyExpectedImages()const{std::lock_guard<std::mutex>l(impl_->mutex);return impl_->pins;}
Failure OriginalLaunch::firstFailure()const{std::lock_guard<std::mutex>l(impl_->mutex);return impl_->first;}
bool OriginalLaunch::current(){std::lock_guard<std::mutex>l(impl_->mutex);return impl_->current();}
int OriginalLaunch::takeEndpointOnce(){std::lock_guard<std::mutex>l(impl_->mutex);if(impl_->transferred){impl_->fail(Failure::Transferred);return -1;}if(!impl_->current())return -1;int fd=impl_->fd;impl_->borrowed=fd;impl_->fd=-1;impl_->transferred=true;return fd;}
std::unique_ptr<accountproof::GenuineAccountChannel> OriginalLaunch::takeAccountChannelOnce(){
 std::lock_guard<std::mutex> l(impl_->mutex);auto&i=*impl_;
 if(i.accountTransferred||i.retired||i.first!=Failure::None||i.accountFD<3)return nullptr;
 if(!detail::validateInheritedEndpoint(i.data,i.pins,i.accountFD,i.accountDevice,i.accountInode,std::chrono::steady_clock::now()+std::chrono::seconds(2))){i.fail(Failure::Endpoint);return nullptr;}
 auto channel=std::unique_ptr<accountproof::GenuineAccountChannel>(new accountproof::GenuineAccountChannel(i.accountFD,i.accountDevice,i.accountInode,i.data,i.pins));
 i.accountFD=-1;i.accountTransferred=true;return channel;
}
OriginalLaunch::SourceParentEndpoint OriginalLaunch::takeSourceParentForAcquisition(){
 std::lock_guard<std::mutex>l(impl_->mutex);auto&i=*impl_;
 if(i.data.role!=Role::NativeClient||i.sourceTransferred||i.retired||i.first!=Failure::None||i.sourceFD<3)return{};
 if(!detail::validateInheritedEndpoint(i.data,i.pins,i.sourceFD,i.sourceDevice,i.sourceInode,std::chrono::steady_clock::now()+std::chrono::seconds(2))){i.fail(Failure::Endpoint);return{};}
 SourceParentEndpoint out{i.sourceFD,i.sourceDevice,i.sourceInode};i.sourceFD=-1;i.sourceTransferred=true;return out;
}
OriginalLaunch::SourceParentEndpoint OriginalLaunch::takeFreshBrokerEndpoint(){
 std::lock_guard<std::mutex>l(impl_->mutex);auto&i=*impl_;
 if(i.data.role!=Role::NativeClient||i.brokerTransferred||i.retired||i.first!=Failure::None||i.brokerFD<3)return{};
 if(!detail::validateInheritedEndpoint(i.data,i.pins,i.brokerFD,i.brokerDevice,i.brokerInode,std::chrono::steady_clock::now()+std::chrono::seconds(2))){i.fail(Failure::Endpoint);return{};}
 SourceParentEndpoint out{i.brokerFD,i.brokerDevice,i.brokerInode};i.brokerFD=-1;i.brokerTransferred=true;return out;
}
OriginalLaunch::SourceParentEndpoint OriginalLaunch::takeFreshStopEndpoint(){
 std::lock_guard<std::mutex>l(impl_->mutex);auto&i=*impl_;
 if(i.data.role!=Role::NativeClient||i.stopTransferred||i.retired||i.first!=Failure::None||i.stopFD<3)return{};
 if(!detail::validateParentControlEndpoint(i.data,i.pins,i.stopFD,i.stopDevice,i.stopInode,std::chrono::steady_clock::now()+std::chrono::seconds(2))){i.fail(Failure::Endpoint);return{};}
 SourceParentEndpoint out{i.stopFD,i.stopDevice,i.stopInode};i.stopFD=-1;i.stopTransferred=true;return out;
}
LocalDrain OriginalLaunch::closeLocal(){
 std::lock_guard<std::mutex>l(impl_->mutex);auto&i=*impl_;i.retired=true;
 auto closeOwned=[&](int&owned,uint64_t dev,uint64_t ino){if(owned<0)return;struct stat st{};if(fstat(owned,&st)||!S_ISSOCK(st.st_mode)||uint64_t(st.st_dev)!=dev||uint64_t(st.st_ino)!=ino){i.unknownClose=true;i.fail(Failure::CloseUnknown);return;}int fd=owned;owned=-1;if(close(fd)){i.unknownClose=true;i.fail(Failure::CloseUnknown);}};
 closeOwned(i.fd,i.device,i.inode);closeOwned(i.accountFD,i.accountDevice,i.accountInode);closeOwned(i.sourceFD,i.sourceDevice,i.sourceInode);closeOwned(i.brokerFD,i.brokerDevice,i.brokerInode);closeOwned(i.stopFD,i.stopDevice,i.stopInode);
 return {!i.transferred&&!i.accountTransferred&&!i.sourceTransferred&&!i.brokerTransferred&&!i.stopTransferred&&!i.unknownClose&&i.fd<0&&i.accountFD<0&&i.sourceFD<0&&i.brokerFD<0&&i.stopFD<0,i.first,false,i.transferred||i.accountTransferred||i.sourceTransferred||i.brokerTransferred||i.stopTransferred};
}
namespace detail {
bool validateInheritedEndpoint(const Readback&data,const IndependentImages&pins,int fd,uint64_t device,uint64_t inode,Deadline deadline){
 const auto&self=data.role==Role::CoreProducer?data.coreChild:data.nativeChild;
 return alive(deadline)&&data.parentCreator.pid==uint32_t(getppid())&&data.parentCreator.uid==uint32_t(geteuid())&&self.pid==uint32_t(getpid())&&self.uid==uint32_t(geteuid())&&socket(fd,device,inode,data.parentCreator,data.role==Role::CoreProducer?data.nativeChild:data.coreChild)&&check(data.parentCreator,pins.parentCreator,deadline)&&check(data.coreChild,pins.coreChild,deadline,data.parentCreator.pid)&&check(data.nativeChild,pins.nativeChild,deadline,data.parentCreator.pid);
}
bool validateNativeCreatedScopeEndpoint(const Readback&data,const IndependentImages&pins,int fd,uint64_t device,uint64_t inode,Deadline deadline){
 const auto&self=data.role==Role::CoreProducer?data.coreChild:data.nativeChild;
 return alive(deadline)&&data.parentCreator.pid==uint32_t(getppid())&&data.parentCreator.uid==uint32_t(geteuid())&&self.pid==uint32_t(getpid())&&self.uid==uint32_t(geteuid())&&socket(fd,device,inode,data.nativeChild,data.coreChild)&&check(data.parentCreator,pins.parentCreator,deadline)&&check(data.coreChild,pins.coreChild,deadline,data.parentCreator.pid)&&check(data.nativeChild,pins.nativeChild,deadline,data.parentCreator.pid);
}
bool validateParentControlEndpoint(const Readback&data,const IndependentImages&pins,int fd,uint64_t device,uint64_t inode,Deadline deadline){
 return data.role==Role::NativeClient&&alive(deadline)&&data.parentCreator.pid==uint32_t(getppid())&&data.parentCreator.uid==uint32_t(geteuid())&&data.nativeChild.pid==uint32_t(getpid())&&data.nativeChild.uid==uint32_t(geteuid())&&socket(fd,device,inode,data.parentCreator,data.parentCreator)&&check(data.parentCreator,pins.parentCreator,deadline)&&check(data.coreChild,pins.coreChild,deadline,data.parentCreator.pid)&&check(data.nativeChild,pins.nativeChild,deadline,data.parentCreator.pid);
}
}
Capture captureOriginalLaunch(Role role,const IndependentImages&pins,Deadline deadline){
 if(entered.exchange(true))return {nullptr,Failure::AlreadyEntered};if(role!=Role::CoreProducer&&role!=Role::NativeClient)return {nullptr,Failure::Frame};if(!alive(deadline))return {nullptr,Failure::Deadline};
 if(!nonzero(pins.parentCreator)||!nonzero(pins.coreChild)||!nonzero(pins.nativeChild))return {nullptr,Failure::IndependentImage};
 struct stat in{};if(fstat(STDIN_FILENO,&in)||!S_ISFIFO(in.st_mode))return {nullptr,Failure::Input};
 uint8_t head[16];if(!exactRead(head,sizeof head,deadline))return {nullptr,Failure::Input};uint64_t version=number(head+8,2);if(memcmp(head,"YNC4LCH1",8)||(version<1||version>4)||head[10]!=uint8_t(role)||head[11])return {nullptr,Failure::Frame};const uint64_t suffixBytes=version==4?96:(version-1)*24;uint64_t n=number(head+12,4);if(n<28+3*44+suffixBytes||n>13312+suffixBytes)return {nullptr,Failure::Frame};std::vector<uint8_t>b(static_cast<size_t>(n));if(!exactRead(b.data(),b.size(),deadline)||!exactEnd(deadline))return {nullptr,Failure::Input};
 auto i=std::make_unique<OriginalLaunch::Impl>();i->data.role=role;i->pins=pins;uint64_t raw=number(b.data(),4);i->data.generation=number(b.data()+4,8);i->device=number(b.data()+12,8);i->inode=number(b.data()+20,8);size_t at=28;
 if(raw<3||raw>INT_MAX||!i->data.generation||!identity(b,at,i->data.parentCreator)||!identity(b,at,i->data.coreChild)||!identity(b,at,i->data.nativeChild))return {nullptr,Failure::Frame};int fd=int(raw);
 int accountFD=-1;uint64_t accountDevice=0,accountInode=0;
 if(version>=2){if(b.size()-at!=suffixBytes||number(b.data()+at,4)!=1)return {nullptr,Failure::Frame};uint64_t afd=number(b.data()+at+4,4);accountDevice=number(b.data()+at+8,8);accountInode=number(b.data()+at+16,8);if(afd<3||afd>INT_MAX||afd==raw||accountInode==0||(accountDevice==i->device&&accountInode==i->inode))return {nullptr,Failure::Frame};accountFD=int(afd);at+=24;}
 int sourceFD=-1;uint64_t sourceDevice=0,sourceInode=0;
 if(version>=3){if(b.size()-at!=(version==4?72:24)||number(b.data()+at,4)!=2)return{nullptr,Failure::Frame};uint64_t sfd=number(b.data()+at+4,4);sourceDevice=number(b.data()+at+8,8);sourceInode=number(b.data()+at+16,8);if(sfd<3||sfd>INT_MAX||sfd==raw||int(sfd)==accountFD||sourceInode==0||(sourceDevice==i->device&&sourceInode==i->inode)||(sourceDevice==accountDevice&&sourceInode==accountInode))return{nullptr,Failure::Frame};sourceFD=int(sfd);at+=24;}
 int brokerFD=-1;uint64_t brokerDevice=0,brokerInode=0;
 if(version==4){if(b.size()-at!=48||number(b.data()+at,4)!=3)return{nullptr,Failure::Frame};uint64_t value=number(b.data()+at+4,4);brokerDevice=number(b.data()+at+8,8);brokerInode=number(b.data()+at+16,8);if(value<3||value>INT_MAX||value==raw||int(value)==accountFD||int(value)==sourceFD||!brokerInode||(brokerDevice==i->device&&brokerInode==i->inode)||(brokerDevice==accountDevice&&brokerInode==accountInode)||(brokerDevice==sourceDevice&&brokerInode==sourceInode))return{nullptr,Failure::Frame};brokerFD=int(value);at+=24;}
 int stopFD=-1;uint64_t stopDevice=0,stopInode=0;
 if(version==4){if(b.size()-at!=24||number(b.data()+at,4)!=4)return{nullptr,Failure::Frame};uint64_t value=number(b.data()+at+4,4);stopDevice=number(b.data()+at+8,8);stopInode=number(b.data()+at+16,8);
  if(role==Role::CoreProducer){if(value||stopDevice||stopInode)return{nullptr,Failure::Frame};}
  else{if(value<3||value>INT_MAX||value==raw||int(value)==accountFD||int(value)==sourceFD||int(value)==brokerFD||!stopInode||(stopDevice==i->device&&stopInode==i->inode)||(stopDevice==accountDevice&&stopInode==accountInode)||(stopDevice==sourceDevice&&stopInode==sourceInode)||(stopDevice==brokerDevice&&stopInode==brokerInode))return{nullptr,Failure::Frame};stopFD=int(value);}at+=24;}
 if(at!=b.size())return {nullptr,Failure::Frame};
 // Exec must clear CLOEXEC to inherit. Restore it immediately at this private
 // entry before any further host work; never require the exec-cleared bit.
 int flags=fcntl(fd,F_GETFD);if(flags<0||fcntl(fd,F_SETFD,flags|FD_CLOEXEC))return {nullptr,Failure::Endpoint};
 const auto&self=role==Role::CoreProducer?i->data.coreChild:i->data.nativeChild;
 if(i->data.parentCreator.pid!=uint32_t(getppid())||self.pid!=uint32_t(getpid())||self.uid!=uint32_t(geteuid())||!socket(fd,i->device,i->inode,i->data.parentCreator,role==Role::CoreProducer?i->data.nativeChild:i->data.coreChild))return {nullptr,Failure::Endpoint};
 i->fd=fd;
 if(stopFD>=0){
  if(!socket(stopFD,stopDevice,stopInode,i->data.parentCreator,i->data.parentCreator)){auto owner=std::unique_ptr<OriginalLaunch>(new OriginalLaunch(std::move(i)));owner->impl_->fail(Failure::Endpoint);return{std::move(owner),Failure::Endpoint};}
  i->stopFD=stopFD;i->stopDevice=stopDevice;i->stopInode=stopInode;
  int sf=fcntl(stopFD,F_GETFD),ss=fcntl(stopFD,F_GETFL);bool configured=sf>=0&&ss>=0&&fcntl(stopFD,F_SETFD,sf|FD_CLOEXEC)==0&&fcntl(stopFD,F_SETFL,ss|O_NONBLOCK)==0;
#ifdef __APPLE__
  int noSignal=1;if(setsockopt(stopFD,SOL_SOCKET,SO_NOSIGPIPE,&noSignal,sizeof noSignal))configured=false;
#endif
  if(!configured){auto owner=std::unique_ptr<OriginalLaunch>(new OriginalLaunch(std::move(i)));owner->impl_->fail(Failure::Endpoint);return{std::move(owner),Failure::Endpoint};}
 }
 if(brokerFD>=0){
  if(!socket(brokerFD,brokerDevice,brokerInode,i->data.parentCreator,role==Role::CoreProducer?i->data.nativeChild:i->data.coreChild)){auto owner=std::unique_ptr<OriginalLaunch>(new OriginalLaunch(std::move(i)));owner->impl_->fail(Failure::Endpoint);return{std::move(owner),Failure::Endpoint};}
  i->brokerFD=brokerFD;i->brokerDevice=brokerDevice;i->brokerInode=brokerInode;
  int bf=fcntl(brokerFD,F_GETFD),bs=fcntl(brokerFD,F_GETFL);bool configured=bf>=0&&bs>=0&&fcntl(brokerFD,F_SETFD,bf|FD_CLOEXEC)==0&&fcntl(brokerFD,F_SETFL,bs|O_NONBLOCK)==0;
#ifdef __APPLE__
  int noSignal=1;if(setsockopt(brokerFD,SOL_SOCKET,SO_NOSIGPIPE,&noSignal,sizeof noSignal))configured=false;
#endif
  if(!configured){auto owner=std::unique_ptr<OriginalLaunch>(new OriginalLaunch(std::move(i)));owner->impl_->fail(Failure::Endpoint);return{std::move(owner),Failure::Endpoint};}
 }
 if(sourceFD>=0){
  if(!socket(sourceFD,sourceDevice,sourceInode,i->data.parentCreator,role==Role::CoreProducer?i->data.nativeChild:i->data.coreChild)){auto owner=std::unique_ptr<OriginalLaunch>(new OriginalLaunch(std::move(i)));owner->impl_->fail(Failure::Endpoint);return{std::move(owner),Failure::Endpoint};}
  i->sourceFD=sourceFD;i->sourceDevice=sourceDevice;i->sourceInode=sourceInode;
  int sf=fcntl(sourceFD,F_GETFD),ss=fcntl(sourceFD,F_GETFL);bool configured=sf>=0&&ss>=0&&fcntl(sourceFD,F_SETFD,sf|FD_CLOEXEC)==0&&fcntl(sourceFD,F_SETFL,ss|O_NONBLOCK)==0;
#ifdef __APPLE__
  int noSignal=1;if(setsockopt(sourceFD,SOL_SOCKET,SO_NOSIGPIPE,&noSignal,sizeof noSignal))configured=false;
#endif
  if(!configured){auto owner=std::unique_ptr<OriginalLaunch>(new OriginalLaunch(std::move(i)));owner->impl_->fail(Failure::Endpoint);return{std::move(owner),Failure::Endpoint};}
 }
 if(accountFD>=0){
  // Account and Current4 remain separate objects/purposes. No wire bytes flow
  // during capture, and no clock here extends Auth's original Source window.
  if(!socket(accountFD,accountDevice,accountInode,i->data.parentCreator,role==Role::CoreProducer?i->data.nativeChild:i->data.coreChild)){auto owner=std::unique_ptr<OriginalLaunch>(new OriginalLaunch(std::move(i)));owner->impl_->fail(Failure::Endpoint);return {std::move(owner),Failure::Endpoint};}
  i->accountFD=accountFD;i->accountDevice=accountDevice;i->accountInode=accountInode;
  int aflags=fcntl(accountFD,F_GETFD),status=fcntl(accountFD,F_GETFL);
  bool configured=aflags>=0&&status>=0&&fcntl(accountFD,F_SETFD,aflags|FD_CLOEXEC)==0&&fcntl(accountFD,F_SETFL,status|O_NONBLOCK)==0;
#ifdef __APPLE__
  int noSignal=1;if(setsockopt(accountFD,SOL_SOCKET,SO_NOSIGPIPE,&noSignal,sizeof noSignal))configured=false;
#endif
  if(!configured){auto owner=std::unique_ptr<OriginalLaunch>(new OriginalLaunch(std::move(i)));owner->impl_->fail(Failure::Endpoint);return {std::move(owner),Failure::Endpoint};}
 }
 auto owner=std::unique_ptr<OriginalLaunch>(new OriginalLaunch(std::move(i)));if(!owner->current()){auto failure=owner->firstFailure();return {std::move(owner),failure};}return {std::move(owner),Failure::None};
}
}
