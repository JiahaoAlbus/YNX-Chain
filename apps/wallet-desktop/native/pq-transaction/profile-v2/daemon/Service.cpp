// Dedicated macOS peer. Launch only the installed root-owned runtime graph.
// It never receives a private key, account backup, signing request or fd from
// Node. The authenticated service chooses and retains the original operation.
#include "Launch.hpp"
#include <spawn.h>
#include <sys/wait.h>
#include <signal.h>

namespace ynx::wallet::profile::daemon {
namespace {
volatile sig_atomic_t stopRequested=0;
void stop(int){stopRequested=1;}
constexpr size_t acquireLimit=24*1024*1024;

using Deadline=Clock::time_point;
void waitFor(int fd,short events,Deadline end){
  auto remaining=std::chrono::duration_cast<Milliseconds>(end-Clock::now()).count();
  require(remaining>0,expired);
  pollfd p{fd,events,0};
  auto rc=poll(&p,1,int(remaining));
  require(rc>0&&(p.revents&(events|POLLHUP))&&!(p.revents&(POLLERR|POLLNVAL)),rc==0?expired:io);
}
void sendAll(int fd,const string& bytes,Deadline end){
  size_t off=0;
  while(off<bytes.size()){
    waitFor(fd,POLLOUT,end);
    const auto n=write(fd,bytes.data()+off,bytes.size()-off);
    require(n>0,io);
    off+=size_t(n);
  }
}
string readLine(int fd,size_t maximum,Deadline end){
  string line;
  std::array<char,16384> part;
  while(line.size()<maximum){
    waitFor(fd,POLLIN,end);
    const auto n=read(fd,part.data(),std::min(maximum-line.size(),part.size()));
    require(n>0,io);
    line.append(part.data(),size_t(n));
    if(memchr(part.data(),'\n',size_t(n))){
      require(line.back()=='\n'&&line.find('\n')==line.size()-1,protocol);
      char extra;
      auto bytes=read(fd,&extra,1);
      require(bytes==0||(bytes<0&&(errno==EWOULDBLOCK||errno==EAGAIN)),protocol);
      return line;
    }
  }
  throw Failure{protocol};
}
void nonblocking(int fd){
  require(fcntl(fd,F_SETFD,FD_CLOEXEC)==0&&fcntl(fd,F_SETFL,O_NONBLOCK)==0,io);
}

class Listener {
  FD parent,listener;
  Node parentID{},endpoint{};
  bool installed=false;
public:
  explicit Listener(Runtime& runtime):parent(child(runtime.root.get(),"service",true)){
    parentID=held(parent.get());
    require(parentID.st_uid==getuid()&&(parentID.st_mode&07777)==0710,identity);
    listener.adopt(socket(AF_UNIX,SOCK_STREAM,0));
    nonblocking(listener.get());
    sockaddr_un addr{};
    static_assert(sizeof(socketPath)<=sizeof(addr.sun_path));
    addr.sun_family=AF_UNIX;addr.sun_len=sizeof(addr);
    memcpy(addr.sun_path,socketPath,sizeof(socketPath));
    // Never unlink a prior listener or repair an interrupted installation.
    const mode_t prior=umask(0117);
    const int result=bind(listener.get(),reinterpret_cast<sockaddr*>(&addr),sizeof(addr));
    umask(prior);
    require(result==0,unavailable);
    endpoint=named(parent.get(),"profile.sock");
    verify(runtime);
    require(listen(listener.get(),8)==0,io);
    installed=true;
  }
  void verify(Runtime& runtime)const{
    require(same(parentID,held(parent.get()))&&same(parentID,named(runtime.root.get(),"service")),changed);
    noACL(parent.get());noACL(socketPath);
    const auto socketNode=named(parent.get(),"profile.sock");
    require(same(socketNode,endpoint)&&S_ISSOCK(socketNode.st_mode)&&socketNode.st_uid==getuid()&&
      socketNode.st_gid==parentID.st_gid&&socketNode.st_nlink==1&&(socketNode.st_mode&07777)==0660,identity);
  }
  void closeListener(Runtime& runtime){
    verify(runtime);
    if(installed&&unlinkat(parent.get(),"profile.sock",0)!=0)terminalDebt=cleanup;
    installed=false;
    listener.closeOnce();
  }
  int acceptOne(){
    pollfd p{listener.get(),POLLIN,0};
    int n=poll(&p,1,500);
    if(!n||(n<0&&errno==EINTR&&stopRequested))return -1;
    require(n==1&&(p.revents&POLLIN),io);
    return accept(listener.get(),nullptr,nullptr);
  }
};
struct Peer {
  int fd;
  Node socketID;
  uid_t uid=0;
  pid_t pid=0;
  audit_token_t audit{};
  explicit Peer(int socket):fd(socket),socketID(connected(fd)){
    nonblocking(fd);
    identityCheck(true);
    require(uid>0&&uid!=getuid()&&pid>1,identity);
  }
  void identityCheck(bool opening=false){
    uid_t user=0;gid_t group=0;pid_t process=0;
    audit_token_t token{};
    socklen_t count=sizeof(token),pidLength=sizeof(process);
    require(getpeereid(fd,&user,&group)==0&&
      getsockopt(fd,SOL_LOCAL,LOCAL_PEERPID,&process,&pidLength)==0&&pidLength==sizeof(process)&&
      getsockopt(fd,SOL_LOCAL,LOCAL_PEERTOKEN,&token,&count)==0&&count==sizeof(token)&&
      token.val[1]==user&&token.val[5]==uint32_t(process)&&sameConnection(fd,socketID),identity);
    if(opening){audit=token;uid=user;pid=process;}
    require(user==uid&&pid==process&&!memcmp(&audit,&token,sizeof(token)),changed);
  }
  void current(const Row& row){
    identityCheck();
    codeIs(wallet,row.clientHash,&audit);
  }
  void awaitEOF(){
    // Closing after write alone would break the client's final audit check.
    waitFor(fd,POLLIN,Clock::now()+Milliseconds(3000));
    char unexpected;
    require(read(fd,&unexpected,1)==0,protocol);
  }
};

struct SpawnOptions {
  posix_spawn_file_actions_t files{};
  posix_spawnattr_t attributes{};
  bool actionsReady=false,attributesReady=false;
  ~SpawnOptions(){
    if(actionsReady&&posix_spawn_file_actions_destroy(&files)!=0)terminalDebt=cleanup;
    if(attributesReady&&posix_spawnattr_destroy(&attributes)!=0)terminalDebt=cleanup;
  }
};
struct Child {
  FD input,output;
  pid_t pid=-1;
  void start(){
    require(pid==-1,concurrent);
    int p[2];
    require(pipe(p)==0,io);
    FD in(p[0]);input.adopt(p[1]);
    require(pipe(p)==0,io);
    output.adopt(p[0]);FD out(p[1]);
    nonblocking(input.get());nonblocking(output.get());
    SpawnOptions options;
    require(posix_spawnattr_init(&options.attributes)==0,io);
    options.attributesReady=true;
    require(posix_spawn_file_actions_init(&options.files)==0,io);
    options.actionsReady=true;
    require(posix_spawnattr_setflags(&options.attributes,POSIX_SPAWN_CLOEXEC_DEFAULT)==0&&
      posix_spawn_file_actions_adddup2(&options.files,in.get(),STDIN_FILENO)==0&&
      posix_spawn_file_actions_adddup2(&options.files,out.get(),STDOUT_FILENO)==0&&
      posix_spawn_file_actions_addopen(&options.files,STDERR_FILENO,"/dev/null",O_WRONLY,0)==0,io);
    char* const args[]={const_cast<char*>(nodePath),const_cast<char*>("--no-global-search-paths"),
      const_cast<char*>("--no-addons"),const_cast<char*>(scriptPath),nullptr};
    char* const env[]={const_cast<char*>("LANG=C"),const_cast<char*>("TZ=UTC"),nullptr};
    pid_t started=-1;
    require(posix_spawn(&started,nodePath,&options.files,&options.attributes,args,env)==0&&started>1,unavailable);
    pid=started;
  }
  void current(){
    require(pid>1,unavailable);
    int status=0;
    const auto rc=waitpid(pid,&status,WNOHANG);
    if(rc==pid)pid=-1;
    require(rc==0,unavailable);
  }
  ~Child(){
    input.closeOnce();
    if(pid>1){
      auto until=Clock::now()+Milliseconds(3000);
      for(;;){
        int status=0;
        auto rc=waitpid(pid,&status,WNOHANG);
        if(rc==pid){
          if(!WIFEXITED(status)||WEXITSTATUS(status)!=0)terminalDebt=cleanup;
          break;
        }
        if((rc<0&&errno!=EINTR)||Clock::now()>=until){terminalDebt=cleanup;break;}
        usleep(10000);
      }
    }
  }
};

string childEnvelope(uid_t uid,pid_t pid,const Row& row,const string& line,bool publishing){
  return encode({to_string(uid),to_string(pid),row.clientHash,
    wallet,row.digest,base64url(line)},publishing?envelopeLimit:1024);
}
void serve(Runtime& runtime,Listener& listener,const LaunchBinding& binding,Registration& registration,int fd){
  Peer peer(fd);
  require(peer.uid==registration.client,identity);
  auto& row=registration.row;
  auto validate=[&]{
    runtime.check();
    listener.verify(runtime);
    registration.current(runtime);
    binding.check(runtime,registration);
    peer.current(row);
    require(!terminalDebt,cleanup);
  };
  validate();
  Child child;
  Selection selection;
  Fields acquiredRequest;
  auto floor=wall();
  auto deadline=Clock::now()+Milliseconds(30000);
  for(unsigned seq=0;seq<=3;seq++){
    const auto line=readLine(fd,seq?1024:publishLimit,
      seq?deadline:std::min(deadline,Clock::now()+Milliseconds(3000)));
    auto end=std::min(deadline,Clock::now()+Milliseconds(2800));
    const auto request=parse(line,seq?1024:publishLimit);
    bool publishing=!seq&&request[1]=="publish";
    require(publishing||line.size()<=1024,protocol);
    Fields publishReply;
    bool release=false;
    if(!seq){
      if(publishing)publishReply=validatePublish(request,row.digest);
      else{
        require(request.size()==6&&request[1]=="acquire"&&(request[2]=="1"||request[2]=="2")&&
          operation(request[3])&&digits(request[4],64)&&request[5]==row.digest,protocol);
        acquiredRequest=request;
      }
      validate();
      child.start();
    }else{
      release=request[1]=="release";
      require((release||(seq<3&&request[1]=="current"))&&request==Fields{version,
        release?"release":"current",selection.lease,acquiredRequest[4],to_string(seq),selection.wireHash},protocol);
    }
    validate();
    child.current();
    const auto now=wall();
    require(now>=floor&&(!seq||now<selection.deadline)&&Clock::now()<end,expired);
    floor=now;
    // The peer never supplies its own UID, PID, code hash or identity. This
    // length-bounded outer envelope has a separate limit from the client wire.
    const auto envelope=childEnvelope(peer.uid,peer.pid,row,line,publishing);
    if(publishing)validate();
    sendAll(child.input.get(),envelope,end);
    auto response=readLine(child.output.get(),(seq||publishing)?1024:acquireLimit,end);
    const auto later=wall();
    require(later>=floor&&(!seq||later<selection.deadline),expired);
    floor=later;
    bool failure=false;
    if(!seq&&!publishing&&response.size()>1024){
      selection.load(response,request,row,later);
      deadline=std::min(deadline,Clock::now()+Milliseconds(selection.deadline-later));
      end=std::min(end,deadline);
    }else{
      auto reply=parse(response,1024);
      if(reply[1]=="error"){
        require(reply.size()==3,protocol);
        decimal(reply[2],INT32_MAX);failure=true;
      }else if(publishing){
        require(reply==publishReply,protocol);
      }else{
        auto expected=request;
        expected[1]=release?"released":"current-ok";
        require(seq&&reply==expected,protocol);
      }
    }
    validate();
    child.current();
    sendAll(fd,response,end);
    if(release||failure||publishing){
      peer.awaitEOF();
      return;
    }
  }
  throw Failure{protocol};
}
} // namespace
int execute(int count,char** args){
  Runtime runtime;
  if(count==2&&string(args[1])=="--check")return 0;
  if(count==3&&string(args[1])=="--check"){
    Registration selected(runtime,uint32_t(decimal(args[2],INT32_MAX)));
    runtime.check();return 0;
  }
  require(count==int(2+launchFieldCount)&&(string(args[1])=="--check"||string(args[1])=="--serve"),argument);
  const LaunchPlan approved(Fields(args+2,args+count));
  require(approved.serviceUID==getuid()&&approved.gid==getgid(),identity);
  Registration registration(runtime,approved.walletUID);
  LaunchBinding binding(runtime,registration,approved);
  runtime.check();registration.current(runtime);binding.check(runtime,registration);
  Node oldSocket{};
  require(fstatat(binding.service.get(),"profile.sock",&oldSocket,AT_SYMLINK_NOFOLLOW)<0&&errno==ENOENT,concurrent);
  if(string(args[1])=="--check")return 0;
  for(int fd=0;fd<=2;fd++)require(fcntl(fd,F_GETFD)>=0,io);
  require(chdir("/")==0,io);
  umask(0077);
  signal(SIGPIPE,SIG_IGN);
  signal(SIGTERM,stop);signal(SIGINT,stop);
  Listener listener(runtime);
  while(!stopRequested&&!terminalDebt){
    const auto raw=listener.acceptOne();
    if(raw<0)continue;
    FD peer(raw);
    try{serve(runtime,listener,binding,registration,raw);}
    catch(const Failure& error){fprintf(stderr,"Wallet profile channel refused (%d)\n",error.code);}
    catch(...){terminalDebt=unknown;}
  }
  listener.closeListener(runtime);
  return terminalDebt;
}
}

#ifndef YNX_WALLET_PROFILE_PUBLIC_CHECK
int main(int argc,char** argv){
  using namespace ynx::wallet::profile;
  try{
    const auto code=daemon::execute(argc,argv);
    if(!code&&!daemon::terminalDebt)return 0;
  }catch(const Failure& failure){
    fprintf(stderr,"Wallet profile unavailable (%d)\n",failure.code);
  }catch(...){}
  return 1;
}
#endif
