// Standalone, private Darwin implementation of the Auth profile symbols.
// No environment selector, JS path, borrowed developer role or test provider.
#include "../NativePQCustody.h"
#include "Platform.hpp"
#include "ProfilePublish.h"

namespace ynx::wallet::profile {
namespace {
struct Directories {
  const uid_t uid=getuid();
  const std::array<string,6> names{{"/","Library","Application Support","YNX Wallet","PQ-V2",to_string(uid)}};
  int dirs[6]={-1,-1,-1,-1,-1,-1},registration=-1,profile=-1;
  Node reg{},original{},service{},endpoint{};
  Row row;
  void inspectSocket(bool initial){
    const auto dir=named(dirs[4],"service");
    require(S_ISDIR(dir.st_mode)&&dir.st_uid==row.serviceUID&&(dir.st_mode&07777)==0710,identity);
    noACL(servicePath);
    Node s{};
    require(lstat(socketPath,&s)==0&&S_ISSOCK(s.st_mode)&&s.st_uid==row.serviceUID&&
      s.st_gid==dir.st_gid&&s.st_nlink==1&&(s.st_mode&07777)==0660,unavailable);
    noACL(socketPath);
    if(initial){service=dir;endpoint=s;}
    require(same(dir,service)&&same(s,endpoint)&&same(named(dirs[4],"service"),service),changed);
  }
  void check(bool initial=false){
    require(uid&&getuid()==uid&&geteuid()==uid&&getgid()==getegid(),identity);
    for(size_t i=0;i<names.size();i++){
      auto d=held(dirs[i]);
      require(safeRoot(d)&&same(d,named(i?dirs[i-1]:AT_FDCWD,names[i])),identity);
      noACL(dirs[i]);
    }
    require(same(reg,named(dirs[5],"admission.json"))&&same(reg,held(registration))&&
            hash(readRow(registration))==row.digest,changed);
    auto n=held(profile);
    require(same(original,n)&&same(n,named(dirs[5],"original"))&&S_ISDIR(n.st_mode)&&
            n.st_uid==uid&&(n.st_mode&07777)==0700&&uint64_t(n.st_dev)==row.device&&
            uint64_t(n.st_ino)==row.inode&&local(profile),changed);
    noACL(profile);
    inspectSocket(initial);
    codeIs(wallet,row.clientHash);
  }
  void openPinned(){
    require(uid&&getuid()==geteuid()&&getgid()==getegid(),identity);
    constexpr int options=O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC;
    for(size_t i=0;i<names.size();i++){
      dirs[i]=openat(i?dirs[i-1]:AT_FDCWD,names[i].c_str(),options);
      require(dirs[i]>=0,absent);
      require(safeRoot(held(dirs[i])),identity);
      noACL(dirs[i]);
    }
    registration=openat(dirs[5],"admission.json",O_RDONLY|O_NONBLOCK|O_NOFOLLOW|O_CLOEXEC);
    require(registration>=0,absent);
    reg=held(registration);
    row.load(readRow(registration),uid);
    profile=openat(dirs[5],"original",options);
    require(profile>=0,absent);
    original=held(profile);
    check(true);
    require(flock(profile,LOCK_EX|LOCK_NB)==0,concurrent);
  }
  void finish(int32_t& debt)noexcept{
    drop(profile,debt);drop(registration,debt);
    for(int i=5;i>=0;i--)drop(dirs[i],debt);
  }
};

struct Channel {
  int fd=-1;
  Node socketID{};
  audit_token_t audit{};
  void identityNow(const Row& row,bool initial=false){
    uid_t uid=0;gid_t gid=0;pid_t pid=0;
    audit_token_t actual{};
    socklen_t size=sizeof(actual),pidsize=sizeof(pid);
    require(getpeereid(fd,&uid,&gid)==0&&uid==row.serviceUID&&
      getsockopt(fd,SOL_LOCAL,LOCAL_PEERPID,&pid,&pidsize)==0&&pidsize==sizeof(pid)&&pid>1&&
      getsockopt(fd,SOL_LOCAL,LOCAL_PEERTOKEN,&actual,&size)==0&&size==sizeof(actual)&&
      actual.val[1]==uid&&actual.val[5]==uint32_t(pid)&&sameConnection(fd,socketID),identity);
    if(initial)audit=actual;
    require(!memcmp(&audit,&actual,sizeof(audit)),changed);
    codeIs(row.serviceId,row.serviceHash,&actual);
  }
  void wait(short events,Clock::time_point end){
    const auto remaining=std::chrono::duration_cast<Milliseconds>(end-Clock::now()).count();
    require(remaining>0,expired);
    pollfd p{fd,events,0};
    const auto rc=poll(&p,1,int(remaining));
    require(rc>0&&(p.revents&events)&&!(p.revents&(POLLERR|POLLNVAL)),rc==0?expired:io);
  }
  void start(const Row& row){
    fd=socket(AF_UNIX,SOCK_STREAM,0);
    int yes=1;
    require(fd>=0&&fcntl(fd,F_SETFD,FD_CLOEXEC)==0&&fcntl(fd,F_SETFL,O_NONBLOCK)==0&&
      setsockopt(fd,SOL_SOCKET,SO_NOSIGPIPE,&yes,sizeof(yes))==0,io);
    socketID=connected(fd);
    sockaddr_un addr{};
    static_assert(sizeof(socketPath)<=sizeof(addr.sun_path));
    addr.sun_family=AF_UNIX;addr.sun_len=sizeof(addr);
    memcpy(addr.sun_path,socketPath,sizeof(socketPath));
    if(connect(fd,reinterpret_cast<sockaddr*>(&addr),sizeof(addr))!=0){
      require(errno==EINPROGRESS,unavailable);
      wait(POLLOUT,Clock::now()+Milliseconds(3000));
      int error=0;socklen_t size=sizeof(error);
      require(getsockopt(fd,SOL_SOCKET,SO_ERROR,&error,&size)==0&&size==sizeof(error)&&error==0,unavailable);
    }
    identityNow(row,true);
  }
  string exchange(const Fields& request,size_t bound,Clock::time_point end){
    const bool publishing=request.size()==6&&request[1]=="publish";
    string data=encode(request,publishing?publishLimit:1024);
    size_t sent=0;
    while(sent<data.size()){
      wait(POLLOUT,end);
      auto n=send(fd,data.data()+sent,data.size()-sent,0);
      require(n>0,io);
      sent+=size_t(n);
    }
    string line;
    std::array<char,16384> part;
    while(line.size()<bound){
      wait(POLLIN,end);
      auto n=recv(fd,part.data(),std::min(part.size(),bound-line.size()),0);
      require(n>0,io);
      line.append(part.data(),size_t(n));
      if(memchr(part.data(),'\n',size_t(n))){
        require(line.back()=='\n'&&line.find('\n')==line.size()-1,protocol);
        char byte;
        auto extra=recv(fd,&byte,1,MSG_PEEK|MSG_DONTWAIT);
        require(extra==0||(extra<0&&(errno==EAGAIN||errno==EWOULDBLOCK)),protocol);
        require(Clock::now()<end,expired);
        return line;
      }
    }
    throw Failure{protocol};
  }
};

struct Lease {
  const pid_t pid=getpid();
  const pthread_t thread=pthread_self();
  uint64_t token=0,floor=wall();
  const Clock::time_point start=Clock::now();
  Clock::time_point end=start+Milliseconds(30000);
  Directories dirs;
  Channel channel;
  Selection selected;
  string op,challenge;
  int32_t first=0,debt=0;
  unsigned sequence=0;
  bool acknowledged=false,broken=false,requestOutstanding=false;

  bool onActor()const{return getpid()==pid&&pthread_equal(thread,pthread_self())&&pthread_main_np();}
  int32_t fail(int32_t code){if(!first)first=code;return first;}
  void checkClock(){
    const uint64_t now=wall();
    require(now>=floor&&(!selected.deadline||now<selected.deadline)&&Clock::now()<end,expired);
    floor=now;
  }
  void current(){
    require(onActor(),identity);
    checkClock();
    dirs.check();
    channel.identityNow(dirs.row);
    checkClock();
  }
  string call(const Fields& fields,size_t bound){
    current();
    // A failed exchange is never replayed on this or a replacement connection.
    broken=true;
    auto line=channel.exchange(fields,bound,std::min(end,Clock::now()+Milliseconds(3000)));
    current();
    broken=false;
    return line;
  }
  void prepare(string operationID){
    op=std::move(operationID);
    dirs.openPinned();
    channel.start(dirs.row);
    uint8_t random[32];
    require(SecRandomCopyBytes(kSecRandomDefault,sizeof(random),random)==errSecSuccess,io);
    challenge=hex(random,sizeof(random));
  }
  void publish(string operationID,const string& original){
    const auto digest=hash(original);
    const auto body=base64url(original);
    prepare(std::move(operationID));
    const auto expected=expectedPublishAck(op,challenge,dirs.row.digest,digest);
    requestOutstanding=true;
    const auto reply=parse(call({version,"publish",op,challenge,dirs.row.digest,body},1024),1024);
    if(reply.size()==3&&reply[1]=="error"){
      const auto reason=int32_t(decimal(reply[2],INT32_MAX));
      requestOutstanding=false;
      throw Failure{reason};
    }
    require(reply==expected,protocol);
    requestOutstanding=false;
    // No lease was issued. Closing this connection terminates the exchange.
  }
  void begin(uint32_t mode,string operationID){
    prepare(std::move(operationID));
    Fields request{version,"acquire",to_string(mode),op,challenge,dirs.row.digest};
    requestOutstanding=true;
    auto response=call(request,24*1024*1024);
    if(response.size()<=1024){
      const auto error=parse(response,1024);
      if(error.size()==3&&error[1]=="error"){
        const auto reason=int32_t(decimal(error[2],INT32_MAX));
        requestOutstanding=false;
        throw Failure{reason};
      }
      throw Failure{protocol};
    }
    selected.load(response,request,dirs.row,floor);
    requestOutstanding=false;
    acknowledged=true;
    end=std::min(end,Clock::now()+Milliseconds(selected.deadline-floor));
    current();
  }
  void step(bool releasing){
    require(acknowledged&&!broken&&sequence<3&&(releasing||sequence<2),protocol);
    Fields request{version,releasing?"release":"current",selected.lease,challenge,to_string(++sequence),selected.wireHash};
    auto response=call(request,1024);
    broken=true;
    auto ack=parse(response,1024);
    checkError(ack);
    request[1]=releasing?"released":"current-ok";
    require(ack==request,protocol);
    broken=false;
  }
  // Views remain stable until release, never published as handles to JS.
  void exportRequest(YNXTransactionOriginalRequestV2& r)const {
    auto view=[](const auto& b)->YNXTransactionBytesV1 {
      return {reinterpret_cast<const uint8_t*>(b.data()),b.size()};
    };
    r.abi_version=2;r.struct_size=sizeof(r);
    r.profile_fd=dirs.profile;r.profile_device=dirs.row.device;r.profile_inode=dirs.row.inode;
    r.operation_id=view(op);r.review_original=view(selected.review);
    r.message_original=view(selected.message);r.policy_original=view(selected.policy);
    r.expected={view(selected.networkID),view(selected.owner),6423,view(selected.keyVersion),
      view(selected.height),view(selected.pkA),view(selected.pkB)};
  }
  void closeOnce()noexcept {
    if(acknowledged&&!broken){
      try{step(true);}catch(const Failure& e){debt=e.code;}catch(...){debt=unknown;}
    }else if(acknowledged||requestOutstanding)debt=unknown;
    drop(channel.fd,debt);
    dirs.finish(debt);
    if(debt)fail(debt);
  }
};

// One main-thread actor for this profile. Never destroy a failed partial
// acquisition until release. On cleanup debt no other operation can sign
// through that actor. No new connection is opened on behalf of a lost one.
struct Owners {
  std::unique_ptr<Lease> active;
  std::unique_ptr<Lease> unresolved;
  uint64_t last=0;
  bool busy=false;
};
Owners state;
struct Guard {
  Guard(){require(pthread_main_np()&&!state.busy,concurrent);state.busy=true;}
  ~Guard(){state.busy=false;}
};
Lease& select(uint64_t token){
  require(token&&state.active&&state.active->token==token&&state.active->onActor(),identity);
  return *state.active;
}

template<class Work> int32_t boundary(Work work)noexcept {
  try{return work();}
  catch(const Failure& e){return e.code;}
  catch(...){return unknown;}
}
} // namespace

int32_t publish(const uint8_t* op,size_t n,const uint8_t* original,size_t size){
  return boundary([&]()->int32_t{
    Guard guard;
    require(op&&n&&n<=128&&original&&size>=2&&size<=originalLimit,argument);
    require(!state.active,concurrent);
    require(!state.unresolved,cleanup);
    string id(reinterpret_cast<const char*>(op),n);
    require(operation(id),argument);
    const string snapshot(reinterpret_cast<const char*>(original),size);
    require(snapshot.front()=='{'&&snapshot.back()=='}',argument);
    auto pending=std::make_unique<Lease>();
    try{pending->publish(std::move(id),snapshot);}
    catch(const Failure& e){pending->fail(e.code);}
    catch(...){pending->fail(unknown);}
    pending->closeOnce();
    auto status=pending->first;
    if(pending->debt)state.unresolved=std::move(pending);
    return status;
  });
}
int32_t acquire(uint32_t mode,const uint8_t* op,size_t count,YNXDesktopPQOriginalLeaseV2* output){
  return boundary([&]()->int32_t{
    Guard guard;
    require((mode==YNX_DESKTOP_PQ_NEW_ONCE_V2||mode==YNX_DESKTOP_PQ_READ_ONLY_V2)&&op&&count&&count<=128&&
      output&&uintptr_t(output)%alignof(YNXDesktopPQOriginalLeaseV2)==0&&!output->token,argument);
    require(!state.active&&state.last<UINT64_MAX,concurrent);
    require(!state.unresolved||mode==YNX_DESKTOP_PQ_READ_ONLY_V2,cleanup);
    string id(reinterpret_cast<const char*>(op),count);
    require(operation(id),argument);
    state.active=std::make_unique<Lease>();
    auto& lease=*state.active;
    lease.token=++state.last;
    *output={};output->token=lease.token;
    try{
      lease.begin(mode,std::move(id));
      lease.exportRequest(output->request);
      return 0;
    }catch(const Failure& e){return lease.fail(e.code);}
     catch(...){return lease.fail(unknown);}
  });
}
int32_t current(uint64_t token){
  return boundary([&]()->int32_t{
    Guard guard;
    auto& lease=select(token);
    if(lease.first)return lease.first;
    try{lease.step(false);return 0;}
    catch(const Failure& e){return lease.fail(e.code);}
    catch(...){return lease.fail(unknown);}
  });
}
int32_t release(uint64_t token){
  return boundary([&]()->int32_t{
    Guard guard;
    auto& lease=select(token);
    lease.closeOnce();
    auto status=lease.first;
    if(lease.debt&&!state.unresolved)state.unresolved=std::move(state.active);
    else state.active.reset();
    return status;
  });
}
} // namespace ynx::wallet::profile

extern "C" int32_t ynx_auth_pq_profile_acquire_v2(uint32_t mode,const uint8_t* op,size_t n,YNXDesktopPQOriginalLeaseV2* out){
  return ynx::wallet::profile::acquire(mode,op,n,out);
}
extern "C" int32_t ynx_auth_pq_profile_current_v2(uint64_t token){
  return ynx::wallet::profile::current(token);
}
extern "C" int32_t ynx_auth_pq_profile_release_v2(uint64_t token){
  return ynx::wallet::profile::release(token);
}

extern "C" int32_t ynx_auth_pq_profile_publish_v2(const uint8_t* op,size_t n,const uint8_t* original,size_t size){
  return ynx::wallet::profile::publish(op,n,original,size);
}
