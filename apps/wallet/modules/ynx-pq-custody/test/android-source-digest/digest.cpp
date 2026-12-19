// Android host JNI control. No key, role, approval or network implementation.
#include "OS43Private.h"
#include "AndroidMemberDigest.h"
#include <jni.h>
#include <cassert>
#include <cstdio>
#include <string>
#include <thread>

namespace ynx::mobilepq::os43 {bool bindAndroid(JNIEnv*);}
using namespace ynx::mobilepq;
int main(int argc,char**argv){
 assert(argc==2);
 JavaVM*vm=nullptr;
 JNIEnv*env=nullptr;
 std::string path="-Djava.class.path="+std::string(argv[1]),checks="-Xcheck:jni";
 JavaVMOption options[]={{path.data(),nullptr},{checks.data(),nullptr}};
 JavaVMInitArgs args{JNI_VERSION_1_8,2,options,JNI_FALSE};
 assert(!JNI_CreateJavaVM(&vm,reinterpret_cast<void**>(&env),&args));
 assert(os43::bindAndroid(env));
 auto run=[&]{
  std::array<unsigned char,32> out{};
  std::vector<unsigned char> b(8388609);
  for(size_t i=0;i<b.size();++i)b[i]=static_cast<unsigned char>((i*41+i/251)%256);
  assert(os43::platformSHA256(nullptr,1,out.data())==os43::unsupported);
  assert(os43::platformSHA256(b.data(),0,out.data())==os43::unsupported);
  assert(os43::platformSHA256(b.data(),1,nullptr)==os43::unsupported);
  assert(os43::platformSHA256(b.data(),b.size(),out.data())==os43::unsupported);
  YNXMobilePQProjection projection{};
  assert(!original::matchOrFillHash(projection,std::vector<unsigned char>(98305,42)));
  assert(!projection.transaction_hash_present);
  for(const size_t n:{1,159,8192,98304,98305,196608,393216,2097152,8388608,98305}){
   const int rc=os43::platformSHA256(b.data(),n,out.data());
   if(rc){std::fprintf(stderr,"public digest rejected: size=%zu status=%d\n",n,rc);std::exit(2);}
   std::printf("%zu ",n);
   for(auto c:out)std::printf("%02x",c);
   std::puts("");
  }
 };
 run();assert(!env->ExceptionCheck());
 std::thread detached([&]{
  run();void *e=nullptr;assert(vm->GetEnv(&e,JNI_VERSION_1_8)==JNI_EDETACHED);
 });
 detached.join();
 assert(!vm->DestroyJavaVM());
}
