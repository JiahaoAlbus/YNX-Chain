// PUBLIC real-process transport fixture. SDK frame DATA only, no Source,
// canonical owner, proof factory, Root or account grant is constructed.
#include "account_proof_channel_private.hpp"
#include "MobileAccountProofWireDATA.hpp"
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <future>
#include <poll.h>
#include <thread>
#include <sys/socket.h>
#include <unistd.h>
using namespace ynx::network::current4launch;
namespace physical=ynx::network::accountproof;
namespace sdk=ynx::sdk::mobile::accountproof;
namespace wire=sdk::wire;
static_assert(physical::originalHeaderBytes==wire::maxFrameBytes-wire::maxPayloadBytes);
static_assert(physical::maxOriginalFrameBytes==wire::maxFrameBytes);
static bool parse(const char*s,std::array<uint8_t,32>&out){if(strlen(s)!=64)return false;for(size_t i=0;i<32;i++){auto h=[](char c)->int{return c>='0'&&c<='9'?c-'0':c>='a'&&c<='f'?c-'a'+10:-1;};int a=h(s[2*i]),b=h(s[2*i+1]);if(a<0||b<0)return false;out[i]=uint8_t(a*16+b);}return true;}
static bool io(int fd,uint8_t*p,size_t n,bool write){auto end=std::chrono::steady_clock::now()+std::chrono::seconds(8);while(n&&std::chrono::steady_clock::now()<end){pollfd f{fd,short(write?POLLOUT:POLLIN),0};if(poll(&f,1,20)<0&&errno!=EINTR)return false;ssize_t k=write?send(fd,p,n,0):recv(fd,p,n,0);if(k<0&&(errno==EINTR||errno==EAGAIN||errno==EWOULDBLOCK))continue;if(k<=0)return false;p+=k;n-=size_t(k);}return !n;}
static bool readFrame(int fd,sdk::Bytes&b){b.resize(97);if(!io(fd,b.data(),b.size(),false))return false;size_t n=0;for(size_t k=93;k<97;k++)n=(n<<8)|b[k];if(n>wire::maxPayloadBytes)return false;b.resize(97+n);return !n||io(fd,b.data()+97,n,false);}
static sdk::Bytes publicBody(){
 // Deliberately PUBLIC codec DATA: these byte arrays are not committed Go
 // policy/LightBlocks and cannot stand in for a protected proof or receipt.
 sdk::CommittedProofViewDATA v;v.proof.chainID="PUBLIC-CONTROLLED-DATA";v.proof.height=1;v.proof.appHash.fill(0x31);v.currentCheckpoint=v.proof;v.currentCheckpoint.height=2;
 auto&a=v.historicalAccount;a.owner="0x0000000000000000000000000000000000000001";a.networkID.fill(0x21);a.nativeChainID=1;a.committedHeight=1;a.executionHeight=2;a.policyOriginal.assign(512,0x50);a.committedAuthorizationStatus="PUBLIC_NOT_AUTHORIZED";a.authorizationStatus="PUBLIC_NOT_AUTHORIZED";
 v.currentAccount=a;v.currentAccount.committedHeight=2;v.currentAccount.executionHeight=3;
 v.blockOriginal.assign(4096,0x42);v.successorOriginal.assign(6144,0x53);return wire::encodeViewDATA(v);
}
static int server(const std::string&mode,int fd){
 // Only this PUBLIC opponent uses the account FD read from its original
 // launch capsule below. Production has no raw-FD setter on genuine holders.
 if(mode=="oversize"||mode=="initialdeadline") {uint8_t b;return io(fd,&b,1,false)?125:0;}
 for(unsigned k=0;k<3;k++){
  sdk::Bytes input;if(!readFrame(fd,input))return 120;auto request=wire::decodeFrameDATA(input);
  if(mode=="cancel"||mode=="concurrentclose"||mode=="timeout"){puts("PUBLIC_ACCOUNT_REQUEST_HELD_NOT_ACK");fflush(stdout);pollfd p{fd,POLLIN,0};poll(&p,1,5000);return 0;}
  wire::FrameDATA response;response.operation=request.operation;response.sequence=request.sequence;response.reader.fill(0x41);response.status=wire::Status::OK;
  if(k==1){if(mode=="body")response.payload=publicBody();else{response.status=wire::Status::NotReady;response.failure={true,71};}}
  if(k==2)response.status=wire::Status::Closed;
  auto bytes=wire::encodeFrameDATA(response);
  if(mode=="maxframe"){
   // Exact physical cap only. This is intentionally NOT a valid SDK proof
   // response. The production SDK consumer must still reject its shape.
   uint32_t n=uint32_t(wire::maxPayloadBytes);for(int j=0;j<4;j++)bytes[93+j]=uint8_t(n>>(24-j*8));
   if(!io(fd,bytes.data(),97,true))return 134;
   std::array<uint8_t,65536> block{};block.fill(0x6d);
   for(size_t left=wire::maxPayloadBytes;left;){size_t count=std::min(left,block.size());if(!io(fd,block.data(),count,true))return 135;left-=count;}
   return 0;
  }
  if(mode=="replyoversize"){uint32_t n=uint32_t(wire::maxPayloadBytes+1);for(int j=0;j<4;j++)bytes[93+j]=uint8_t(n>>(24-j*8));if(!io(fd,bytes.data(),97,true))return 121;return 0;}
  if(mode=="truncated"){if(!io(fd,bytes.data(),40,true))return 122;shutdown(fd,SHUT_RDWR);return 0;}
  if(mode=="body"&&k==1){for(size_t at=0;at<bytes.size();){size_t n=std::min<size_t>(257,bytes.size()-at);if(!io(fd,bytes.data()+at,n,true))return 123;at+=n;std::this_thread::sleep_for(std::chrono::milliseconds(1));}}
  else if(!io(fd,bytes.data(),bytes.size(),true))return 123;
 }
 return 0;
}
int main(int argc,char**argv){
 if(argc!=6)return 90;Role role=strcmp(argv[1],"core")==0?Role::CoreProducer:Role::NativeClient;IndependentImages pins;
 if(!parse(argv[2],pins.parentCreator)||!parse(argv[3],pins.coreChild)||!parse(argv[4],pins.nativeChild))return 91;
 // PUBLIC fixture-only passthrough: record actual dynamic account FD from the
 // last 24 bytes, then hand the unchanged original bootstrap to the genuine
 // mother. This is not a product capture/constructor or account proof codec.
 std::vector<uint8_t> original;uint8_t buf[2048];
 while(true){pollfd p{STDIN_FILENO,POLLIN,0};if(poll(&p,1,10000)<=0)return 126;ssize_t n=read(STDIN_FILENO,buf,sizeof buf);if(n<0&&errno==EINTR)continue;if(n<0)return 127;if(!n)break;original.insert(original.end(),buf,buf+n);if(original.size()>13352)return 128;}
 if(original.size()<40||original[8]!=0||original[9]!=2)return 129;
 const size_t tail=original.size()-24;uint32_t accountFD=0;for(size_t k=tail+4;k<tail+8;k++)accountFD=(accountFD<<8)|original[k];
 int input[2];if(pipe(input)||dup2(input[0],STDIN_FILENO)<0)return 130;close(input[0]);
 std::thread pass([&]{size_t at=0;while(at<original.size()){ssize_t n=write(input[1],original.data()+at,original.size()-at);if(n<0&&errno==EINTR)continue;if(n<=0)break;at+=size_t(n);}close(input[1]);});
 const std::string mode=argv[5];auto result=captureOriginalLaunch(role,pins,std::chrono::steady_clock::now()+std::chrono::seconds(10));pass.join();
 if(!result.owner||result.failure!=Failure::None||!result.owner->current())return 92;
 if(role==Role::CoreProducer){try{int code=server(mode,int(accountFD));puts("PUBLIC_ACCOUNT_SERVER_DATA_DONE_NOT_PROOF");fflush(stdout);sleep(1);return code;}catch(...){return 124;}}
 auto channel=result.owner->takeAccountChannelOnce();if(!channel||!channel->current()||result.owner->takeAccountChannelOnce())return 93;
 int c4=result.owner->takeEndpointOnce();if(c4<3||c4==int(accountFD))return 94;
 if(mode!="body"){if(close(c4))return 94;result.owner->closeLocal();}
 if(!channel->current())return 95; // independent purpose
 wire::SequenceDATA sequence;wire::FrameDATA request;request.sequence=1;
 auto bytes=wire::encodeFrameDATA(request);sdk::Bytes reply{0xa5};
 const auto deadline=[] {return std::chrono::steady_clock::now()+std::chrono::seconds(8);};
 if(mode=="initialdeadline"){
  auto r=channel->originalFrameExchange(bytes,reply,std::chrono::steady_clock::now()-std::chrono::milliseconds(1));
  if(r.complete||r.unknown||r.requestBytesWritten||r.replyBytesRead||r.failure!=physical::Failure::Deadline||reply!=sdk::Bytes{0xa5}||channel->current())return 136;
 }else if(mode=="timeout"){
  auto r=channel->originalFrameExchange(bytes,reply,std::chrono::steady_clock::now()+std::chrono::seconds(2));
  if(r.complete||!r.unknown||r.requestBytesWritten!=97||r.replyBytesRead||r.failure!=physical::Failure::Deadline||reply!=sdk::Bytes{0xa5}||channel->current())return 137;
  auto again=channel->originalFrameExchange(bytes,reply,deadline());if(again.complete||again.requestBytesWritten||again.failure!=physical::Failure::Retired)return 138;
 }else if(mode=="maxframe"){
  auto r=channel->originalFrameExchange(bytes,reply,deadline());
  wire::FrameDATA expected;expected.operation=sdk::Operation::Open;expected.status=wire::Status::OK;expected.sequence=1;expected.reader.fill(0x41);auto header=wire::encodeFrameDATA(expected);
  uint32_t n=uint32_t(wire::maxPayloadBytes);for(int j=0;j<4;j++)header[93+j]=uint8_t(n>>(24-j*8));
  if(!r.complete||r.unknown||r.rootAdmission||r.sourceAdmission||r.requestBytesWritten!=97||r.replyBytesRead!=wire::maxFrameBytes||reply.size()!=wire::maxFrameBytes||!std::equal(header.begin(),header.end(),reply.begin())||!std::all_of(reply.begin()+97,reply.end(),[](uint8_t v){return v==0x6d;}))return 139;
  printf("PUBLIC_MAX_FRAME_BYTES=%zu BODY_BYTES=%zu PHYSICAL_DATA_NOT_SDK_PROOF\n",reply.size(),reply.size()-97);fflush(stdout);
 }else if(mode=="oversize"){
  uint32_t n=uint32_t(wire::maxPayloadBytes+1);for(int j=0;j<4;j++)bytes[93+j]=uint8_t(n>>(24-j*8));auto r=channel->originalFrameExchange(bytes,reply,deadline());
  if(r.complete||r.unknown||r.requestBytesWritten||r.failure!=physical::Failure::FrameBound||reply!=sdk::Bytes{0xa5})return 96;
 }else if(mode=="cancel"||mode=="concurrentclose"){
  auto pending=std::async(std::launch::async,[&]{return channel->originalFrameExchange(bytes,reply,deadline());});
  const auto barrier=deadline();while(access("release-cancel",F_OK)!=0&&std::chrono::steady_clock::now()<barrier)std::this_thread::sleep_for(std::chrono::milliseconds(5));
  if(access("release-cancel",F_OK)!=0){channel->retire();(void)pending.get();return 131;}
  if(mode=="concurrentclose"){
   auto a=std::async(std::launch::async,[&]{return channel->close(std::chrono::steady_clock::now());});auto b=std::async(std::launch::async,[&]{return channel->close(deadline());});
   auto poll=a.get(),settled=b.get();
   if((poll.physicalComplete&&!poll.localUsersDrained)||poll.remoteCompletionKnown||poll.remotePhysicalComplete||!settled.localUsersDrained||!settled.physicalComplete||settled.remoteCompletionKnown||settled.remotePhysicalComplete)return 140;
   // Scheduling may settle before the zero-time poll or leave real pending
   // debt. Record the observed branch; never force a timing-dependent RED.
   printf("PUBLIC_CONCURRENT_CLOSE_POLL_USERS=%d PHYSICAL=%d FOLLOWUP_USERS=%d PHYSICAL=%d REMOTE_UNKNOWN\n",poll.localUsersDrained,poll.physicalComplete,settled.localUsersDrained,settled.physicalComplete);fflush(stdout);
  }else{
   sdk::Bytes other{0x5a};auto busy=channel->originalFrameExchange(bytes,other,deadline());if(busy.failure!=physical::Failure::Busy||other!=sdk::Bytes{0x5a})return 97;
   channel->retire();
  }
  auto r=pending.get();if(r.complete||!r.unknown||r.requestBytesWritten!=97||reply!=sdk::Bytes{0xa5})return 98;
 }else if(mode=="truncated"||mode=="replyoversize"){
  auto r=channel->originalFrameExchange(bytes,reply,deadline());if(r.complete||!r.unknown||r.requestBytesWritten!=97||reply!=sdk::Bytes{0xa5}||channel->current())return 99;
  auto again=channel->originalFrameExchange(bytes,reply,deadline());if(again.complete||again.requestBytesWritten||again.failure!=physical::Failure::Retired)return 100;
 }else{
  for(unsigned k=0;k<3;k++){
   request.operation=k==0?sdk::Operation::Open:k==1?sdk::Operation::Read:sdk::Operation::Close;request.sequence=k+1;if(k)request.reader.fill(0x41);sequence.request(request);bytes=wire::encodeFrameDATA(request);
   auto r=channel->originalFrameExchange(bytes,reply,deadline());if(!r.complete||r.unknown||r.rootAdmission||r.sourceAdmission||r.requestBytesWritten!=bytes.size())return 101;
   auto response=wire::decodeFrameDATA(reply);sequence.response(response);
   if(k==1){
    if(!sequence.opened||sequence.reader!=request.reader)return 102;
    if(mode=="body"){
     wire::FrameDATA expected;expected.operation=sdk::Operation::Read;expected.status=wire::Status::OK;expected.sequence=2;expected.reader.fill(0x41);expected.payload=publicBody();
     if(response.payload!=expected.payload||reply!=wire::encodeFrameDATA(expected)||r.replyBytesRead!=reply.size()||reply.size()<=2048)return 132;
     printf("PUBLIC_BODY_ORIGINAL_FRAME_BYTES=%zu PAYLOAD_BYTES=%zu DATA_ONLY_NOT_PROOF\n",reply.size(),response.payload.size());fflush(stdout);
    }else if(response.status!=wire::Status::NotReady)return 102;
   }
  }
 }
 auto drain=channel->close(deadline());if(!drain.localUsersDrained||!drain.physicalComplete||drain.remoteCompletionKnown||drain.remotePhysicalComplete||!channel->isClosed())return 103;
 if(mode=="body"){
  if(!result.owner->current()||close(c4))return 133;
  puts("PUBLIC_ACCOUNT_CLOSED_CURRENT4_STILL_CURRENT_INDEPENDENT_PURPOSE");fflush(stdout);result.owner->closeLocal();
 }
 printf("PUBLIC_GENUINE_ACCOUNT_CHANNEL_%s_LOCAL_DRAINED_REMOTE_UNKNOWN_NOT_ROOT\n",mode.c_str());fflush(stdout);sleep(1);return 0;
}
