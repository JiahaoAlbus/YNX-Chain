#include "OS43Private.h"
#include "AndroidOS43Bind.h"
#include "Wrapped43Record.h"
#include <jni.h>
#include <algorithm>
#include <cerrno>
#include <cstring>
#include <fcntl.h>
#include <mutex>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>
#include <vector>
namespace ynx::mobilepq::os43 {
namespace {
JavaVM* machine=nullptr;jclass api=nullptr;std::mutex bindingMutex;
struct Environment {
 JNIEnv* env=nullptr;bool attached=false;
 Environment(){if(!machine)return;auto code=machine->GetEnv(reinterpret_cast<void**>(&env),JNI_VERSION_1_6);
  if(code==JNI_EDETACHED){
#if defined(__ANDROID__)
   attached=machine->AttachCurrentThread(&env,nullptr)==JNI_OK;
#else
   attached=machine->AttachCurrentThread(reinterpret_cast<void**>(&env),nullptr)==JNI_OK;
#endif
  }else if(code!=JNI_OK)env=nullptr;
 }
 ~Environment(){if(attached)machine->DetachCurrentThread();}
 bool clear(){if(env&&env->ExceptionCheck()){env->ExceptionClear();return true;}return false;}
};
struct Result {
 int32_t code=unsupported;uint32_t level=0;bool possible=false;std::vector<uint8_t> bytes;
 ~Result(){wipe(bytes.data(),bytes.size());}
 Result()=default;Result(const Result&)=delete;Result&operator=(const Result&)=delete;
 Result(Result&&)=default;
};
jbyteArray array(JNIEnv* e,const uint8_t* p,size_t n,size_t limit=65536){if(n>limit)return nullptr;auto a=e->NewByteArray(jsize(n));if(a&&n)e->SetByteArrayRegion(a,0,jsize(n),reinterpret_cast<const jbyte*>(p));return a;}
void clearArray(JNIEnv* e,jbyteArray a){if(!a)return;auto n=e->GetArrayLength(a);std::vector<jbyte> zero(size_t(n),0);if(n)e->SetByteArrayRegion(a,0,n,zero.data());e->DeleteLocalRef(a);}
Result unpack(Environment& scope,jobject object){
 Result out;auto e=scope.env;if(!object||scope.clear())return out;
 auto type=e->GetObjectClass(object);auto code=e->GetMethodID(type,"getCode","()I"),level=e->GetMethodID(type,"getProtection","()I"),possible=e->GetMethodID(type,"getPossible","()Z"),bytes=e->GetMethodID(type,"getBytes","()[B");
 if(!code||!level||!possible||!bytes||scope.clear()){e->DeleteLocalRef(type);e->DeleteLocalRef(object);return out;}
 out.code=e->CallIntMethod(object,code);out.level=uint32_t(e->CallIntMethod(object,level));out.possible=e->CallBooleanMethod(object,possible);
 auto data=static_cast<jbyteArray>(e->CallObjectMethod(object,bytes));
 if(scope.clear()){out.code=denied;}else if(data){auto n=e->GetArrayLength(data);if(n<0||n>65536)out.code=bounds;else{out.bytes.resize(size_t(n));if(n)e->GetByteArrayRegion(data,0,n,reinterpret_cast<jbyte*>(out.bytes.data()));}clearArray(e,data);}
 e->DeleteLocalRef(type);e->DeleteLocalRef(object);return out;
}
std::string alias(const YNXMobileOS43Descriptor& d){return "com.ynx.wallet.pq43.v1."+itemID(d);}
Result inspect(const YNXMobileOS43Descriptor& d){
 Environment s;if(!s.env||!api)return {};auto method=s.env->GetStaticMethodID(api,"inspect","(Ljava/lang/String;)Lcom/ynx/wallet/pq/NativeSecure43$Result;");
 if(!method||s.clear())return {};auto a=s.env->NewStringUTF(alias(d).c_str());auto o=s.env->CallStaticObjectMethod(api,method,a);s.env->DeleteLocalRef(a);return unpack(s,o);
}

// Only the digest primitive is shared. Source has its own per-file bounds,
// checked by HeldOriginals and the type-specific Source verifier. Its largest
// public input is an 8 MiB policy/registered record. Never materialize an
// entire large input on the managed heap or concatenate per-chunk hashes.
int32_t digestSource(Environment& s,const uint8_t* p,size_t n,uint8_t* out){
 auto e=s.env;
 if(e->PushLocalFrame(8)!=JNI_OK){s.clear();return denied;}
 struct Frame {JNIEnv* env;~Frame(){env->PopLocalFrame(nullptr);}} frame{e};
 auto type=e->FindClass("java/security/MessageDigest");
 if(s.clear()||!type)return denied;
 auto get=e->GetStaticMethodID(type,"getInstance","(Ljava/lang/String;)Ljava/security/MessageDigest;");
 if(s.clear()||!get)return denied;
 auto update=e->GetMethodID(type,"update","([BII)V");
 if(s.clear()||!update)return denied;
 auto finish=e->GetMethodID(type,"digest","()[B");
 if(s.clear()||!finish)return denied;
 auto algorithm=e->NewStringUTF("SHA-256");
 if(s.clear()||!algorithm)return denied;
 auto md=e->CallStaticObjectMethod(type,get,algorithm);
 if(s.clear()||!md)return denied;
 constexpr size_t chunk=49152;
 auto bytes=e->NewByteArray(chunk);
 if(s.clear()||!bytes)return denied;
 int32_t status=ok;
 while(n){
  const jsize count=static_cast<jsize>(std::min(n,chunk));
  e->SetByteArrayRegion(bytes,0,count,reinterpret_cast<const jbyte*>(p));
  if(s.clear()){status=denied;break;}
  e->CallVoidMethod(md,update,bytes,jint(0),count);
  if(s.clear()){status=denied;break;}
  n-=count;p+=count;
 }
 clearArray(e,bytes);
 if(s.clear()||status!=ok)return denied;
 auto result=static_cast<jbyteArray>(e->CallObjectMethod(md,finish));
 if(s.clear()||!result||e->GetArrayLength(result)!=32)return denied;
 e->GetByteArrayRegion(result,0,32,reinterpret_cast<jbyte*>(out));
 return s.clear()?denied:ok;
}

}
bool bindAndroid(JNIEnv* e){std::lock_guard<std::mutex> lock(bindingMutex);if(api)return true;if(e->GetJavaVM(&machine)!=JNI_OK)return false;auto local=e->FindClass("com/ynx/wallet/pq/NativeSecure43");if(!local){e->ExceptionClear();return false;}api=static_cast<jclass>(e->NewGlobalRef(local));e->DeleteLocalRef(local);return api!=nullptr;}
int32_t platformSHA256(const uint8_t* p,size_t n,uint8_t* out){
 // Members stay bounded at 96 KiB before reaching this function. The
 // Android credential, storage, and single-array limits are unchanged.
 constexpr size_t digestLimit=98304;
 Environment s;if(!s.env||!api||!p||!n||n>8388608||!out)return unsupported;
 if(n>digestLimit)return digestSource(s,p,n,out);
 auto method=s.env->GetStaticMethodID(api,"digest","([B)[B");if(s.clear()||!method)return denied;
 auto input=array(s.env,p,n,digestLimit);
 if(s.clear()||!input){if(input)s.env->DeleteLocalRef(input);return denied;}
 auto output=static_cast<jbyteArray>(s.env->CallStaticObjectMethod(api,method,input));
 const bool digestFailed=s.clear();clearArray(s.env,input);
 if(s.clear()||digestFailed||!output||s.env->GetArrayLength(output)!=32){if(output)clearArray(s.env,output);return denied;}
 s.env->GetByteArrayRegion(output,0,32,reinterpret_cast<jbyte*>(out));
 const bool failed=s.clear();clearArray(s.env,output);return (s.clear()||failed)?denied:0;
}
int32_t platformInput(const YNXMobileOS43Descriptor& d,Credential& out){
 Environment s;if(!s.env||!api)return unsupported;auto method=s.env->GetStaticMethodID(api,"inputOriginal","(I)Lcom/ynx/wallet/pq/NativeSecure43$Result;");if(!method||s.clear())return denied;
 auto result=unpack(s,s.env->CallStaticObjectMethod(api,method,jint(d.ui_timeout_ms)));if(result.code)return result.code;if(result.bytes.size()!=43)return invalid;std::copy(result.bytes.begin(),result.bytes.end(),out.begin());return 0;
}
int32_t platformRead(const YNXMobileOS43Descriptor& d,Credential& out,YNXMobileOS43Protection& protection){
 std::vector<uint8_t> record;auto code=storage_only::readRecord(d,record);if(code)return code;
 Environment s;if(!s.env||!api)return unsupported;auto method=s.env->GetStaticMethodID(api,"unwrap","(Ljava/lang/String;[B[BII)Lcom/ynx/wallet/pq/NativeSecure43$Result;");if(!method||s.clear())return denied;
 auto a=s.env->NewStringUTF(alias(d).c_str());auto wrapped=array(s.env,record.data()+88,71);auto aad=array(s.env,record.data(),88);
 auto result=unpack(s,s.env->CallStaticObjectMethod(api,method,a,wrapped,aad,jint(d.minimum_protection),jint(d.ui_timeout_ms)));
 s.env->DeleteLocalRef(a);clearArray(s.env,wrapped);clearArray(s.env,aad);if(result.code)return result.code;if(result.bytes.size()!=43)return invalid;
 code=platformSHA256(record.data(),record.size(),protection.item_identity);if(code)return code;
 protection.platform=2;protection.protection=result.level;protection.user_presence=1;std::copy(result.bytes.begin(),result.bytes.end(),out.begin());return 0;
}
int32_t platformCurrent(const YNXMobileOS43Descriptor& d,const YNXMobileOS43Protection& p){
 std::vector<uint8_t> record;auto code=storage_only::readRecord(d,record);if(code)return code;uint8_t digest[32];code=platformSHA256(record.data(),record.size(),digest);if(code)return code;
 if(p.platform!=2||memcmp(digest,p.item_identity,32))return changed;auto result=inspect(d);return result.code?result.code:result.level!=p.protection||result.level<d.minimum_protection?denied:ok;
}
Effect platformImportAbsent(const YNXMobileOS43Descriptor& d,const Credential& c){
 auto lock=storage_only::lockDirectory(d);if(!lock.valid())return {denied,false};std::vector<uint8_t> record;auto existing=storage_only::readRecord(d,record);if(existing!=missing)return {existing==0?exists:existing,false};
 Environment s;if(!s.env||!api)return {unsupported,false};auto method=s.env->GetStaticMethodID(api,"sealAbsent","(Ljava/lang/String;[B[BII)Lcom/ynx/wallet/pq/NativeSecure43$Result;");if(!method||s.clear())return {denied,false};
 auto a=s.env->NewStringUTF(alias(d).c_str());auto value=array(s.env,c.data(),43);auto aad=metadata(d);auto context=array(s.env,aad.data(),aad.size());
 auto result=unpack(s,s.env->CallStaticObjectMethod(api,method,a,value,context,jint(d.minimum_protection),jint(d.ui_timeout_ms)));
 s.env->DeleteLocalRef(a);clearArray(s.env,value);clearArray(s.env,context);if(result.code)return {result.code,result.possible};if(result.bytes.size()!=71||result.level<d.minimum_protection)return {denied,true};
 record.assign(aad.begin(),aad.end());record.insert(record.end(),result.bytes.begin(),result.bytes.end());
 auto written=storage_only::writeAbsent(d,lock,record);return {written.code,true};

}
Effect platformRemoveExact(const YNXMobileOS43Descriptor& d){
 auto lock=storage_only::lockDirectory(d);if(!lock.valid())return {denied,false};std::vector<uint8_t> record;storage_only::Identity original{};auto present=storage_only::readRecord(d,record,&original);if(present!=ok&&present!=missing)return {present,false};
 Environment s;if(!s.env||!api)return {unsupported,false};auto method=s.env->GetStaticMethodID(api,"removeExact","(Ljava/lang/String;I)Lcom/ynx/wallet/pq/NativeSecure43$Result;");if(!method||s.clear())return {denied,false};auto a=s.env->NewStringUTF(alias(d).c_str());
 auto result=unpack(s,s.env->CallStaticObjectMethod(api,method,a,jint(d.ui_timeout_ms)));s.env->DeleteLocalRef(a);if(result.code)return {result.code,result.possible};
 if(present==ok){auto removed=storage_only::removeExact(d,lock,original);if(removed)return {unknown,true};}
 return {ok,result.possible||present==ok};
}
}
