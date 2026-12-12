// PUBLIC process fixture only. This is not a Native Source/Current4 owner host.
#include "current4_launch_private.hpp"
#include <cerrno>
#include <cstdio>
#include <cstring>
#include <unistd.h>
using namespace ynx::network::current4launch;
static bool parse(const char*s,std::array<uint8_t,32>&out){if(strlen(s)!=64)return false;for(size_t i=0;i<32;i++){auto h=[](char c)->int{return c>='0'&&c<='9'?c-'0':c>='a'&&c<='f'?c-'a'+10:-1;};int a=h(s[2*i]),b=h(s[2*i+1]);if(a<0||b<0)return false;out[i]=uint8_t(a*16+b);}return true;}
int main(int argc,char**argv){
 if(argc!=6)return 90;Role role=strcmp(argv[1],"core")==0?Role::CoreProducer:Role::NativeClient;IndependentImages pins;
 if(!parse(argv[2],pins.parentCreator)||!parse(argv[3],pins.coreChild)||!parse(argv[4],pins.nativeChild))return 91;
 const bool partial=strcmp(argv[5],"partial")==0;if(partial)pins.parentCreator[0]^=0x80;
 auto result=captureOriginalLaunch(role,pins,std::chrono::steady_clock::now()+std::chrono::seconds(10));
 if(partial){if(!result.owner||result.failure!=Failure::IndependentImage||result.owner->takeEndpointOnce()!=-1)return 92;auto drain=result.owner->closeLocal();if(!drain.physicalComplete||drain.remoteCompletionKnown||drain.first!=Failure::IndependentImage)return 93;puts("PUBLIC_PARTIAL_ADOPTED_LOCAL_DRAINED_NOT_ROOT");fflush(stdout);sleep(1);return 0;}
 if(!result.owner||result.failure!=Failure::None||!result.owner->current())return 94;
 int fd=result.owner->takeEndpointOnce();if(fd<3)return 95;
 printf("PUBLIC_MOTHER_CAPTURED role=%u actual_fd=%d parent=%u core=%u native=%u generation=%llu authority=false\n",unsigned(role),fd,result.owner->readback().parentCreator.pid,result.owner->readback().coreChild.pid,result.owner->readback().nativeChild.pid,(unsigned long long)result.owner->readback().generation);fflush(stdout);
 char b='M';if(role==Role::NativeClient){if(write(fd,&b,1)!=1||read(fd,&b,1)!=1||b!='K')return 96;}else{if(read(fd,&b,1)!=1||b!='M')return 97;b='K';if(write(fd,&b,1)!=1)return 98;}
 puts("PUBLIC_MOTHER_SOCKET_IO_COMPLETE_NOT_POLICY");fflush(stdout);
 while(read(fd,&b,1)>0){}
 if(close(fd))return 99;auto drain=result.owner->closeLocal();if(drain.physicalComplete||!drain.endpointTransferred||drain.remoteCompletionKnown)return 100;
 return 0;
}
