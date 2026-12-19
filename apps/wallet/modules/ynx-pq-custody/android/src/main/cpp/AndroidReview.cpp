#include "AndroidReviewBind.h"
#include "PendingSelection.h"
#include <mutex>
namespace ynx::mobilepq::review {
namespace {
std::mutex gate;JavaVM* machine=nullptr;jclass api=nullptr;
jmethodID createMethod=nullptr,approveMethod=nullptr,currentMethod=nullptr,closeMethod=nullptr;
// SerialCustodyWorker is a native std::thread. Detaching it after confirm()
// would replace the Java Thread captured by NativeSelectedApproval and make
// both current() and close() reject the original child. Sign and submit can
// hold two children at once. Borrow an existing attachment without owning it.
struct ReviewActor {
 JavaVM* owned=nullptr;
 unsigned calls=0,children=0;
 void detachIfIdle()noexcept{
  if(owned&&!calls&&!children&&owned->DetachCurrentThread()==JNI_OK)owned=nullptr;
 }
 ~ReviewActor(){if(owned)owned->DetachCurrentThread();}
};
thread_local ReviewActor actor;
struct Env{
 JNIEnv*e=nullptr;
 explicit Env(bool creating=false){
  std::lock_guard<std::mutex>guard(gate);
  if(!machine||!api||(!creating&&!actor.children))return;
  JNIEnv*current=nullptr;
  auto r=machine->GetEnv(reinterpret_cast<void**>(&current),JNI_VERSION_1_6);
  if(r==JNI_EDETACHED){
   // Losing a live actor is terminal. Never substitute a new Java Thread.
   if(!creating||actor.children||actor.calls||actor.owned)return;
   if(machine->AttachCurrentThread(&current,nullptr)!=JNI_OK)return;
   actor.owned=machine;
  }else if(r!=JNI_OK)return;
  e=current;
  ++actor.calls;
 }
 Env(const Env&)=delete;
 Env&operator=(const Env&)=delete;
 ~Env(){if(e){--actor.calls;actor.detachIfIdle();}}
 bool failed(){if(e&&e->ExceptionCheck()){e->ExceptionClear();return true;}return false;}
};
}
bool bindAndroid(JNIEnv*e)noexcept{
 try{
  std::lock_guard<std::mutex>guard(gate);if(api)return true;
  JavaVM*m=nullptr;if(!e||e->GetJavaVM(&m)!=JNI_OK)return false;
  auto cls=e->FindClass("com/ynx/wallet/pq/NativeSelectedApproval");
  if(!cls){e->ExceptionClear();return false;}
  createMethod=e->GetStaticMethodID(cls,"create","(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;II)Lcom/ynx/wallet/pq/NativeSelectedApproval;");
  if(createMethod)approveMethod=e->GetMethodID(cls,"approve","()I");
  if(approveMethod)currentMethod=e->GetMethodID(cls,"current","()Z");
  if(currentMethod)closeMethod=e->GetMethodID(cls,"close","()Z");
  if(!closeMethod||e->ExceptionCheck()){e->ExceptionClear();e->DeleteLocalRef(cls);return false;}
  api=static_cast<jclass>(e->NewGlobalRef(cls));e->DeleteLocalRef(cls);
  if(!api||e->ExceptionCheck()){e->ExceptionClear();if(api)e->DeleteGlobalRef(api);api=nullptr;return false;}
  machine=m;return true;
 }catch(...){return false;}
}
int32_t Child::confirm(const std::string&prompt,const std::string&pin,const std::string&binding,
                      uint32_t protection,uint32_t timeout)noexcept{
 try{
  if(held||pin.size()!=64||binding.size()!=64||prompt.empty()||prompt.size()>1024||
     timeout>120000||timeout<1000)return 9901;
  if(picker::PendingSelectionScope::stopped())return 9903;
  Env s(true);if(!s.e)return 9902;
  if(s.e->PushLocalFrame(8)<0){s.failed();return 9902;}
  auto p=s.e->NewStringUTF(prompt.c_str());
  auto key=p?s.e->NewStringUTF(pin.c_str()):nullptr;
  auto digest=key?s.e->NewStringUTF(binding.c_str()):nullptr;
  if(digest&&!s.failed()){
   auto obj=s.e->CallStaticObjectMethod(api,createMethod,p,key,digest,jint(protection),jint(timeout));
   if(!s.failed()&&obj)held=s.e->NewGlobalRef(obj);
  }
  if(held)++actor.children; // partial holds survive dismissal/exception until close ACK
  auto error=s.failed();s.e->PopLocalFrame(nullptr);
  if(error||!held)return 9902;
  if(picker::PendingSelectionScope::stopped())return 9903;
  auto result=s.e->CallIntMethod(held,approveMethod);
  if(s.failed())return 9902;
  return !result&&picker::PendingSelectionScope::stopped()?9903:result;
 }catch(...){return 9902;}
}
bool Child::current()const noexcept{
 try{
  if(!held||picker::PendingSelectionScope::stopped())return false;
  Env s;if(!s.e)return false;
  auto accepted=s.e->CallBooleanMethod(held,currentMethod);
  return !s.failed()&&accepted==JNI_TRUE&&!picker::PendingSelectionScope::stopped();
 }catch(...){return false;}
}
bool Child::close()noexcept{
 try{
  if(!held)return true;
  Env s;if(!s.e)return false;
  auto closed=s.e->CallBooleanMethod(held,closeMethod);
  if(s.failed()||closed!=JNI_TRUE)return false;
  s.e->DeleteGlobalRef(held);held=nullptr;--actor.children;return true;
 }catch(...){return false;}
}
}
// Only called on the synchronous custody actor, never the UI callback.
// A stopped approval must still close through its exact system callback.
extern "C" JNIEXPORT jboolean JNICALL
Java_com_ynx_wallet_pq_NativeSelectedApproval_nativeSelectionStopped(JNIEnv*,jobject){
 return ynx::mobilepq::picker::PendingSelectionScope::stopped()?JNI_TRUE:JNI_FALSE;
}
