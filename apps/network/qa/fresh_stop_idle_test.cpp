// PUBLIC process/transport fixture only. No Source is constructed or admitted.
// Count real regular-file reads in the original identity checker; bytes and
// syscall results are unchanged. Production never links this translation unit.
#include <unistd.h>
#include <sys/stat.h>
#include <atomic>
#include <algorithm>
#include <cerrno>
#include <climits>
#include <cstring>
#include <fcntl.h>
#include <fstream>
#include <mutex>
#include <poll.h>
#include <sstream>
#include <sys/socket.h>
#include <sys/un.h>
#include <vector>
#ifdef __APPLE__
#include <CommonCrypto/CommonDigest.h>
#include <libproc.h>
#include <sys/proc_info.h>
#endif
static std::atomic<size_t> publicImageReads{0};
static ssize_t publicObservedRead(int fd,void*buffer,size_t n){
 struct stat s{};if(!fstat(fd,&s)&&S_ISREG(s.st_mode))++publicImageReads;
 return ::read(fd,buffer,n);
}
#define read publicObservedRead
#include "current4_launch_private.cpp"
#undef read
#include "fresh_scope_broker_private.hpp"
#include <cstdio>
#include <cstring>
#include <fstream>
#include <fcntl.h>
#include <thread>

namespace launch=ynx::network::current4launch;
namespace fresh=ynx::network::freshscope;
namespace auth=ynx::auth::mobile::receipt;
static std::atomic<size_t> publicAuthCalls{0};
namespace ynx::auth::mobile::receipt {
ynx::core::mobile::registered::Failure originalEngineSourceCurrent(OriginalEngineSource*)noexcept{++publicAuthCalls;return{true,1};}
ynx::core::mobile::registered::Failure readOriginalEngineSelection(OriginalEngineSource*,EngineSelection&)noexcept{++publicAuthCalls;return{true,1};}
ynx::core::mobile::registered::Failure retainOriginalEngineSource(OriginalEngineSource*)noexcept{++publicAuthCalls;return{true,1};}
ynx::core::mobile::registered::Failure releaseOriginalEngineSource(OriginalEngineSource*)noexcept{++publicAuthCalls;return{true,1};}
}
static bool parsePin(const char*s,std::array<uint8_t,32>&out){if(strlen(s)!=64)return false;auto hex=[](char c){return c>='0'&&c<='9'?c-'0':c>='a'&&c<='f'?c-'a'+10:-1;};for(size_t i=0;i<32;i++){int a=hex(s[2*i]),b=hex(s[2*i+1]);if(a<0||b<0)return false;out[i]=uint8_t(a*16+b);}return true;}
int main(int argc,char**argv){
 if(argc!=6)return 100;
 launch::IndependentImages pins;if(!parsePin(argv[2],pins.parentCreator)||!parsePin(argv[3],pins.coreChild)||!parsePin(argv[4],pins.nativeChild))return 101;
 const bool core=!strcmp(argv[1],"core");const std::string mode=argv[5];
 auto captured=launch::captureOriginalLaunch(core?launch::Role::CoreProducer:launch::Role::NativeClient,pins,std::chrono::steady_clock::now()+std::chrono::seconds(8));
 if(captured.failure!=launch::Failure::None||!captured.owner)return 102;
 if(core){puts("PUBLIC_STOP_IDLE_CORE_CAPTURED_NOT_ROOT");fflush(stdout);for(;;)pause();}
 auto stop=captured.owner->takeFreshStopControlOnce();if(!stop)return 103;
 publicImageReads=0;
 for(int i=0;i<4;i++){
  auto o=stop->poll(std::chrono::steady_clock::now()+std::chrono::milliseconds(15));
  if(o.requested||o.failure!=fresh::Failure::None)return 104;
 }
 auto idleReads=publicImageReads.load();printf("PUBLIC_STOP_IDLE_READS=%zu\n",idleReads);fflush(stdout);
 if(idleReads)return 105;
 if(mode=="replaced-slot"){
  int fd=-1;std::ifstream("PUBLIC-own-stop-slot")>>fd;if(fd<3)return 106;
  int pipes[2];if(pipe(pipes))return 107;
  if(close(fd)||dup2(pipes[0],fd)!=fd)return 108;
  if(pipes[0]!=fd)close(pipes[0]);
  auto o=stop->poll(std::chrono::steady_clock::now()+std::chrono::milliseconds(15));
  if(o.requested||o.failure!=fresh::Failure::Custody||publicImageReads.load()!=0)return 109;
  stop.reset();if(fcntl(fd,F_GETFD)<0)return 110;
  close(fd);close(pipes[1]);
  puts("PUBLIC_STOP_IDLE_REPLACED_SLOT_REJECTED_REPLACEMENT_RETAINED_NOT_ROOT");fflush(stdout);
 }else{
  puts("PUBLIC_STOP_IDLE_READY_FOR_ORIGINAL_STOP_NOT_ROOT");fflush(stdout);
  fresh::StopObservation o;const auto until=std::chrono::steady_clock::now()+std::chrono::seconds(8);
  do{o=stop->poll(std::chrono::steady_clock::now()+std::chrono::milliseconds(30));if(o.failure!=fresh::Failure::None)return 111;}while(!o.requested&&std::chrono::steady_clock::now()<until);
  if(!o.requested||!o.nonce||publicImageReads.load()==0)return 112;
  printf("PUBLIC_STOP_IDLE_ORIGINAL_NONCE=%llu_IDENTITY_READS=%zu_NOT_ROOT\n",(unsigned long long)o.nonce,publicImageReads.load());fflush(stdout);
 }
 if(publicAuthCalls.load())return 113;
 // No ACK is fabricated: this narrow fixture tests raw STOP observation,
 // not actual Source/Reader draining. Parent must keep UNKNOWN and reap locally.
 std::this_thread::sleep_for(std::chrono::seconds(2));return 0;
}
