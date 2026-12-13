// Isolated public parsing, descriptor and refusal controls. No trust row is
// installed. No command opens a real Wallet credential or starts a service.
#include "Profile.cpp"
#include <iostream>
#include <thread>
#include <cassert>
#ifdef NDEBUG
#error These tests require assertions
#endif

namespace {
using namespace ynx::wallet::profile;
using std::string;

template<class F> void refused(F f){
  try{f();assert(false);}catch(const Failure& e){assert(e.code);}
}
void wire(){
  auto hex64=[](char c){return string(64,c);};
  Fields registration{version,"registration","501",wallet,string(40,'1'),serviceIdentifier,
    string(40,'2'),"502",hex64('3'),hex64('4'),hex64('5'),hex64('6'),registry,network,"6423","41","42"};
  Row row{};
  row.load(encode(registration),501);
  assert(row.device==41&&row.inode==42&&row.serviceUID==502);
  for(auto pair:std::vector<std::pair<int,string>>{{2,"502"},{3,"com.ynxweb4.developer.testnetpreview"},
      {3,"com.ynxweb4.wallet.accountqa"},{4,"x"},{7,"501"},{7,"0"},{8,hex64('0')},{12,hex64('2')},
      {13,hex64('4')},{14,"1"},{15,"0"},{16,"18446744073709551616"}}){
    auto bad=registration;bad[pair.first]=pair.second;
    refused([&]{Row other;other.load(encode(bad),501);});
  }
  assert(decimal("18446744073709551615")==UINT64_MAX);
  for(auto invalid:{"","0","01","-3","3.4","18446744073709551616"})refused([&]{decimal(invalid);});
  assert(operation("machine-op_123")&&!operation("../other")&&!operation(string(129,'x')));
  const Fields request{version,"acquire","2","machine-op_123",hex64('a'),row.digest};
  Fields response{version,"acquired","2",request[3],request[4],row.digest,hex64('b'),"10300",network,
    "0x"+string(40,'c'),"6423","1","9007199254740993",string(5184,'a'),string(128,'b'),
    "e30","AAAADQAAABZZTlgtTkFUSVZFLVRSQU5TRkVSL3Yy","e30","41","42"};
  auto frame=[](const Fields& fields){
    string s="[";
    for(auto& field:fields){if(s.size()>1)s+=',';s+='"';s+=field;s+='"';}
    return s+"]\n";
  };
  const auto line=frame(response);
  Selection selection{};
  selection.load(line,request,row,10000);
  assert(selection.height=="9007199254740993"&&selection.wireHash==hash(line));
  assert(selection.pkA.size()==2592&&selection.pkB.size()==64);
  assert(selection.message.size()==30);
  for(auto pair:std::vector<std::pair<int,string>>{{1,"released"},{2,"1"},{3,"machine-op_124"},{4,hex64('9')},
      {5,hex64('5')},{6,hex64('0')},{7,"10000"},{7,"40001"},{8,hex64('6')},{9,"0xabc"},
      {10,"1"},{11,"0"},{12,"02"},{13,string(5182,'1')},{14,string(128,'A')},
      {15,"e31"},{16,"e30"},{17,"e30="},{18,"42"},{19,"99"}}){
    auto bad=response;bad[pair.first]=pair.second;
    refused([&]{Selection candidate;candidate.load(frame(bad),request,row,10000);});
  }
  for(auto malformed:{line+"\n",line+line,line.substr(0,line.size()-1),string("[ ]\n")})
    refused([&]{parse(malformed,24576);});
  refused([&]{parse(line,1024);});
  try{checkError(parse(encode({version,"error","911"}),1024));assert(false);}
  catch(const Failure& e){assert(e.code==911);}
}

void physical(){
  char name[]="/private/tmp/pq-profile-public.XXXXXXXX";
  const char* root=mkdtemp(name);assert(root);
  int fd=open(root,O_RDONLY|O_DIRECTORY|O_CLOEXEC);
  assert(fd>=0&&flock(fd,LOCK_EX|LOCK_NB)==0);
  noACL(fd);noACL(root);
  int other=open(root,O_RDONLY|O_DIRECTORY|O_CLOEXEC);
  assert(other>=0&&flock(other,LOCK_EX|LOCK_NB)==-1&&errno==EWOULDBLOCK);
  assert(same(held(fd),held(other)));
  assert(close(other)==0);
  assert(mkdirat(fd,"a",0700)==0);
  const auto original=named(fd,"a");
  assert(renameat(fd,"a",fd,"b")==0&&mkdirat(fd,"a",0700)==0);
  assert(!same(original,named(fd,"a")));
  assert(unlinkat(fd,"a",AT_REMOVEDIR)==0&&unlinkat(fd,"b",AT_REMOVEDIR)==0);
  int local=socket(AF_UNIX,SOCK_STREAM,0);
  assert(local>=0);
  sockaddr_un addr{};
  addr.sun_family=AF_UNIX;addr.sun_len=sizeof(addr);
  const string path=string(root)+"/public.sock";
  memcpy(addr.sun_path,path.c_str(),path.size()+1);
  const auto prior=umask(0117);
  assert(bind(local,reinterpret_cast<sockaddr*>(&addr),sizeof(addr))==0);
  umask(prior);
  assert((named(fd,"public.sock").st_mode&07777)==0660);
  noACL(path.c_str());
  assert(listen(local,1)==0);
  int caller=socket(AF_UNIX,SOCK_STREAM,0);
  assert(caller>=0&&connect(caller,reinterpret_cast<sockaddr*>(&addr),sizeof(addr))==0);
  int accepted=accept(local,nullptr,nullptr);
  assert(accepted>=0);
  for(int endpoint:{caller,accepted}){
    audit_token_t actual{};
    pid_t process=0;
    socklen_t length=sizeof(actual),plen=sizeof(process);
    assert(getsockopt(endpoint,SOL_LOCAL,LOCAL_PEERTOKEN,&actual,&length)==0&&length==sizeof(actual));
    assert(getsockopt(endpoint,SOL_LOCAL,LOCAL_PEERPID,&process,&plen)==0&&plen==sizeof(process));
    assert(process==getpid()&&actual.val[1]==getuid()&&actual.val[5]==uint32_t(process));
    refused([&]{codeIs(wallet,string(40,'f'),&actual);});
  }
  assert(close(caller)==0);
  audit_token_t disconnected{};
  socklen_t length=sizeof(disconnected);
  assert(getsockopt(accepted,SOL_LOCAL,LOCAL_PEERTOKEN,&disconnected,&length)<0&&errno==ENOTCONN);
  assert(close(accepted)==0);
  assert(sameConnection(local,connected(local))&&named(fd,"public.sock").st_nlink==1);
  assert(close(local)==0&&unlink(path.c_str())==0);
  assert(close(fd)==0&&rmdir(root)==0);
}
void frames(){
  for(auto response:{string("ok\n"),string("first\nextra"),string("overlong\n")}){
    int pair[2];
    assert(socketpair(AF_UNIX,SOCK_STREAM,0,pair)==0);
    Channel c;c.fd=pair[0];
    assert(fcntl(c.fd,F_SETFL,O_NONBLOCK)==0);
    const Fields req{version,"public"};
    assert(write(pair[1],response.data(),response.size())==ssize_t(response.size()));
    auto exchange=[&]{return c.exchange(req,8,Clock::now()+Milliseconds(250));};
    if(response=="ok\n")assert(exchange()==response);else refused(exchange);
    char b[1024];auto n=read(pair[1],b,sizeof(b));assert(n>0&&string(b,size_t(n))==encode(req));
    assert(close(pair[0])==0&&close(pair[1])==0);
  }
}
void noCapability(){
  uint8_t op[]={'o','p'};
  YNXDesktopPQOriginalLeaseV2 result{};
  assert(ynx_auth_pq_profile_acquire_v2(3,op,2,&result)==argument&&!result.token);
  assert(ynx_auth_pq_profile_acquire_v2(1,op,0,&result)==argument&&!result.token);
  assert(ynx_auth_pq_profile_current_v2(0)!=0&&ynx_auth_pq_profile_release_v2(0)!=0);
  uint8_t object[]={'{','}'};
  assert(ynx_auth_pq_profile_publish_v2(op,2,nullptr,2)==argument);
  assert(ynx_auth_pq_profile_publish_v2(op,2,object,originalLimit+1)==argument);
  assert(ynx_auth_pq_profile_publish_v2(op,2,op,2)==argument);
  assert(ynx_auth_pq_profile_publish_v2(op,0,object,2)==argument);
  runningStatus(kSecCodeStatusValid);
  refused([]{runningStatus(0);});
  refused([]{runningStatus(kSecCodeStatusDebugged|kSecCodeStatusValid);});
  std::thread wrong([&]{
    assert(ynx_auth_pq_profile_acquire_v2(2,op,2,&result)==concurrent);
    assert(ynx_auth_pq_profile_publish_v2(op,2,object,2)==concurrent);
  });
  wrong.join();assert(!result.token);
}
}
int main(){
  const char* stage="wire";
  try{
    wire();stage="physical";physical();stage="frames";frames();stage="noCapability";noCapability();
    std::cout<<"PASS public wire, descriptor identity, exclusion, frame bounds and no capability\n";
  }catch(const ynx::wallet::profile::Failure& e){
    std::cerr<<stage<<" failed: "<<e.code<<" errno "<<errno<<"\n";return 1;
  }
}
