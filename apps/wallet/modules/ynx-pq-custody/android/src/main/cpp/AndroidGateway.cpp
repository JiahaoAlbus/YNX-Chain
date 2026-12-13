#include "AndroidGateway.h"
#include <jni.h>
#include <mutex>

namespace ynx::mobilepq::gateway {
namespace {
constexpr int32_t Unknown=8106;
std::mutex guard;
JavaVM* machine=nullptr;
jclass api=nullptr;
jmethodID post=nullptr,read=nullptr;

struct Flight {
 YNXMobilePQCapture* capture;
 const Bytes& member;
 Bytes& response;
 bool& selected;
 jstring host,pin;
 unsigned phase=0;
};
thread_local Flight* flight=nullptr;
// A read cannot borrow the broadcast path or its body callback.
struct Read {
 const Bytes& member;
 const std::function<bool()>& current;
 jstring host,pin;
 unsigned phase=0;
 bool enter(unsigned next)noexcept{
  if(next!=phase+1)return false;
  phase=99;
  try{if(!current())return false;}catch(...){return false;}
  phase=next;
  return true;
 }
};
thread_local Read* reading=nullptr;
struct Scope {
 JNIEnv* e;JavaVM* vm;bool attached;
 ~Scope(){
  flight=nullptr;reading=nullptr;
  if(e->ExceptionCheck())e->ExceptionClear();
  e->PopLocalFrame(nullptr);
  if(attached)vm->DetachCurrentThread();
 }
};
bool enter(unsigned phase)noexcept{
 if(!flight||phase!=flight->phase+1)return false;
 flight->phase=99;
 try{
  if(ynx_auth_mobile_pq_current_v1(flight->capture,YNX_MOBILE_PQ_CURRENT_BROADCAST))return false;
  flight->phase=phase;
  return true;
 }catch(...){return false;}
}
}
bool bindAndroid(JNIEnv* env)noexcept{
 try{
  std::lock_guard<std::mutex> lock(guard);
  if(api)return true;
  JavaVM* vm=nullptr;
  if(!env||env->GetJavaVM(&vm)!=JNI_OK)return false;
  jclass cls=env->FindClass("com/ynx/wallet/pq/NativeGatewayTransport");
  if(!cls){env->ExceptionClear();return false;}
  auto method=env->GetStaticMethodID(cls,"publish","(Ljava/lang/String;Ljava/lang/String;I)Z");
  auto get=method?env->GetStaticMethodID(cls,"lookup","(Ljava/lang/String;Ljava/lang/String;I)Z"):nullptr;
  if(get)api=static_cast<jclass>(env->NewGlobalRef(cls));
  env->DeleteLocalRef(cls);
  if(!api||env->ExceptionCheck()){
   env->ExceptionClear();if(api)env->DeleteGlobalRef(api);api=nullptr;return false;
  }
  machine=vm;post=method;read=get;return true;
 }catch(...){return false;}
}
bool available()noexcept{
 try{std::lock_guard<std::mutex> lock(guard);return api&&machine&&post&&read;}catch(...){return false;}
}
// No global handle, no Java-provided bytes to publish. Only the same worker
// while inside send() may select the request, and then take its body once.
extern "C" JNIEXPORT jboolean JNICALL
Java_com_ynx_wallet_pq_NativeGatewayTransport_begin(JNIEnv*e,jclass,jstring host,jstring pin,jint length){
 return flight&&e->IsSameObject(host,flight->host)&&e->IsSameObject(pin,flight->pin)&&
        length==jint(flight->member.size())&&enter(1)?JNI_TRUE:JNI_FALSE;
}
extern "C" JNIEXPORT jboolean JNICALL
Java_com_ynx_wallet_pq_NativeGatewayTransport_beforeHeaders(JNIEnv*,jclass){
 return enter(2)?JNI_TRUE:JNI_FALSE;
}
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_ynx_wallet_pq_NativeGatewayTransport_takeOriginal(JNIEnv*e,jclass){
 if(!enter(3))return nullptr;
 const auto&member=flight->member;
 auto value=e->NewByteArray(jsize(member.size()));
 if(value)e->SetByteArrayRegion(value,0,jsize(member.size()),reinterpret_cast<const jbyte*>(member.data()));
 return value;
}
// Adopt only a fixed DATA observation before the response/socket is closed.
// The server body, original Member, exception and headers never enter Hermes.
extern "C" JNIEXPORT jboolean JNICALL
Java_com_ynx_wallet_pq_NativeGatewayTransport_record(JNIEnv* e,jclass,jbyteArray observation){
 if(!flight||flight->phase!=3||!observation||e->GetArrayLength(observation)!=71)return JNI_FALSE;
 auto&bytes=flight->response;
 e->GetByteArrayRegion(observation,0,71,reinterpret_cast<jbyte*>(bytes.data()));
 if(e->ExceptionCheck())return JNI_FALSE;
 flight->phase=4;
 flight->selected=true;
 return JNI_TRUE;
}
extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_ynx_wallet_pq_NativeGatewayTransport_beginLookup(JNIEnv* e,jclass,jstring host,jstring pin,jint size){
 if(!reading||!e->IsSameObject(host,reading->host)||!e->IsSameObject(pin,reading->pin)||
    size!=jint(reading->member.size())||!reading->enter(1))return nullptr;
 auto value=e->NewByteArray(size);
 if(value)e->SetByteArrayRegion(value,0,size,reinterpret_cast<const jbyte*>(reading->member.data()));
 return value;
}
extern "C" JNIEXPORT jboolean JNICALL
Java_com_ynx_wallet_pq_NativeGatewayTransport_beforeLookup(JNIEnv*,jclass){
 return reading&&reading->enter(2)?JNI_TRUE:JNI_FALSE;
}
template<typename Run>
static int32_t withTransport(const Destination& dest,const Bytes& member,Run run)noexcept{
 try{
  if(reading||flight||!available()||!eligible(dest,dest.networkID,dest.nativeChainID)||
     member.empty()||member.size()>MaxMember)return Unknown;
  JNIEnv* e=nullptr;
  auto rc=machine->GetEnv(reinterpret_cast<void**>(&e),JNI_VERSION_1_6);
  bool attached=rc==JNI_EDETACHED;
  if(attached){if(machine->AttachCurrentThread(&e,nullptr)!=JNI_OK)return Unknown;}
  else if(rc!=JNI_OK||!e)return Unknown;
  if(e->PushLocalFrame(4)<0){
   e->ExceptionClear();if(attached)machine->DetachCurrentThread();return Unknown;
  }
  Scope scope{e,machine,attached};
  auto host=e->NewStringUTF(dest.host.c_str());
  auto pin=host?e->NewStringUTF(dest.spkiSHA256.c_str()):nullptr;
  if(!pin||e->ExceptionCheck())return Unknown;
  return run(e,host,pin);
 }catch(...){return Unknown;}
}
bool lookup(const Destination& dest,const Bytes& member,const std::function<bool()>& current)noexcept{
 return withTransport(dest,member,[&](JNIEnv* e,jstring host,jstring pin)->int32_t{
  Read original{member,current,host,pin};
  reading=&original;
  auto ok=e->CallStaticBooleanMethod(api,read,host,pin,jint(member.size()));
  return !e->ExceptionCheck()&&ok==JNI_TRUE&&original.phase==2?0:Unknown;
 })==0;
}
int32_t send(YNXMobilePQCapture* capture,const Destination& dest,const Bytes& member,
             Bytes& response,bool& selected)noexcept{
 selected=false;
 if(!capture)return Unknown;
 return withTransport(dest,member,[&](JNIEnv* e,jstring host,jstring pin)->int32_t{
  response.resize(71);
  Flight original{capture,member,response,selected,host,pin};
  flight=&original;
  auto ok=e->CallStaticBooleanMethod(api,post,host,pin,jint(member.size()));
  return !e->ExceptionCheck()&&ok==JNI_TRUE&&original.phase==4&&selected?0:Unknown;
 });
}
}
