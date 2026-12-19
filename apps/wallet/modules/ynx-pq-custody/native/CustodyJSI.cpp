#include "CustodyJSI.h"
#include "SerialCustodyWorker.h"
#include "RuntimeBinding.h"
#include "NativeAccountPicker.h"
#include "PendingSelection.h"
#include <atomic>
#include <mutex>
namespace ynx::mobilepq {
namespace jsi=facebook::jsi;
namespace {
struct RuntimeOwner {
 std::shared_ptr<SerialCustodyWorker> worker=std::make_shared<SerialCustodyWorker>();
 std::shared_ptr<facebook::react::CallInvoker> invoker;
 jsi::Runtime* runtime=nullptr;
 std::atomic<bool> alive{true};
 std::atomic<bool> ready{false};
 uint64_t binding=0;
 bool pickerBound=false; // adopted before any JSI installation can throw
 uint64_t nextCompletion=1; // JS-thread completion ID, never a custody ID
};
std::mutex bootMutex;std::shared_ptr<RuntimeOwner> boot;RuntimeBinding bindings;
jsi::Value cause(jsi::Runtime& rt,Cause c){
 if(!c.present)return jsi::Value::null();jsi::Object o(rt);o.setProperty(rt,"kind","native-code");o.setProperty(rt,"code",double(c.code));return o;
}
jsi::Value hex(jsi::Runtime& rt,const uint8_t* data,size_t n,bool present){
 if(!present)return jsi::Value::null();const char* digits="0123456789abcdef";std::string text="0x";
 for(size_t i=0;i<n;i++){text+=digits[data[i]>>4];text+=digits[data[i]&15];}return jsi::String::createFromUtf8(rt,text);
}
jsi::Object publicOutcome(jsi::Runtime& rt,const Outcome& out,bool succeeded){
 jsi::Object o(rt);o.setProperty(rt,"version",1);o.setProperty(rt,"state",jsi::String::createFromUtf8(rt,out.state));
 o.setProperty(rt,"operationSucceeded",succeeded);o.setProperty(rt,"signEntered",out.signEntered);o.setProperty(rt,"submitEntered",out.submitEntered);
 o.setProperty(rt,"restoreEntered",out.restoreEntered);o.setProperty(rt,"storageConfirmed",out.storageConfirmed);o.setProperty(rt,"closed",out.closed);
 o.setProperty(rt,"cancelled",out.cancelled);
 o.setProperty(rt,"queryEntered",out.queryEntered);o.setProperty(rt,"primitiveStatus",double(out.primitiveStatus));o.setProperty(rt,"primitiveCleanup",double(out.primitiveCleanup));
 o.setProperty(rt,"firstCause",cause(rt,out.firstCause));o.setProperty(rt,"cleanupCause",cause(rt,out.cleanupCause));
 o.setProperty(rt,"account",hex(rt,out.projection.account,20,out.projectionAvailable));
 o.setProperty(rt,"networkId",hex(rt,out.projection.network_id,32,out.projectionAvailable));
 o.setProperty(rt,"operationDigest",hex(rt,out.operationDigest.data(),out.operationDigest.size(),out.operationDigestAvailable));
 o.setProperty(rt,"requestDigest",hex(rt,out.projection.request_digest,32,out.projectionAvailable));
 o.setProperty(rt,"transactionHash",hex(rt,out.projection.transaction_hash,32,out.projectionAvailable&&out.projection.transaction_hash_present));
 o.setProperty(rt,"memberRetained",out.memberRetained);o.setProperty(rt,"reviewAvailable",out.reviewSelected);
 o.setProperty(rt,"submissionObserved",out.submissionSelected);o.setProperty(rt,"queryObserved",out.querySelected);
 if(out.osOutcome.available){jsi::Object os(rt);os.setProperty(rt,"action",out.osOutcome.action==2?"import-absent":"remove-exact");
  os.setProperty(rt,"phase",out.osOutcome.phase==1?"entered":out.osOutcome.phase==2?"unknown":"recorded");os.setProperty(rt,"effectPossible",bool(out.osOutcome.effect_possible));os.setProperty(rt,"ackConfirmed",bool(out.osOutcome.ack_confirmed));
  os.setProperty(rt,"firstCause",cause(rt,{bool(out.osOutcome.first_present),out.osOutcome.first_code}));o.setProperty(rt,"osOperation",std::move(os));
 }else o.setProperty(rt,"osOperation",jsi::Value::null());
 o.setProperty(rt,"canRetry",false);o.setProperty(rt,"consensusFinality",false);o.setProperty(rt,"clearsOriginal",false);return o;
}
using Completion=std::function<jsi::Value(jsi::Runtime&)>;
using Work=std::function<Completion()>;
jsi::Value promise(jsi::Runtime& rt,const std::shared_ptr<RuntimeOwner>& owner,Work work){
 auto executor=jsi::Function::createFromHostFunction(rt,jsi::PropNameID::forAscii(rt,"pqCompletion"),2,
 [owner,work=std::move(work)](jsi::Runtime& rt,const jsi::Value&,const jsi::Value* args,size_t count)->jsi::Value{
  if(count!=2||!owner->alive.load())throw jsi::JSError(rt,"PQ_RUNTIME_CLOSED");
  if(owner->nextCompletion==UINT64_MAX)throw jsi::JSError(rt,"PQ_COMPLETION_CAPACITY");
  auto ticket=std::to_string(owner->nextCompletion++);
  // Promise functions remain owned by the JS runtime's Map. No jsi::Value or
  // Function crosses onto the custody worker or survives runtime teardown in
  // a C++ shared_ptr. Invalidating the runtime can therefore drop its Map.
  jsi::Object callbacks(rt);callbacks.setProperty(rt,"resolve",args[0]);callbacks.setProperty(rt,"reject",args[1]);
  auto pending=rt.global().getPropertyAsObject(rt,"__ynxPQPendingV1");
  pending.getPropertyAsFunction(rt,"set").callWithThis(rt,pending,jsi::String::createFromUtf8(rt,ticket),std::move(callbacks));
  owner->worker->enqueue([owner,work,ticket]{
   Completion completion;bool failed=false;
   try{if(owner->alive.load())completion=work();else failed=true;}catch(...){failed=true;}
   // Native result/session was adopted on the worker BEFORE this UI delivery.
   owner->invoker->invokeAsync([owner,completion,ticket,failed]{
    if(!owner->alive.load())return;
    auto& rt=*owner->runtime;
    try{
     auto pending=rt.global().getPropertyAsObject(rt,"__ynxPQPendingV1");auto key=jsi::String::createFromUtf8(rt,ticket);
     auto value=pending.getPropertyAsFunction(rt,"get").callWithThis(rt,pending,key);
     pending.getPropertyAsFunction(rt,"delete").callWithThis(rt,pending,key);
     if(!value.isObject())return;auto callbacks=value.getObject(rt);
     if(failed){callbacks.getPropertyAsFunction(rt,"reject").call(rt,jsi::String::createFromAscii(rt,"PQ_NATIVE_OPERATION_RETAINED"));return;}
     callbacks.getPropertyAsFunction(rt,"resolve").call(rt,completion(rt));
    }catch(...){/* UI delivery failure cannot erase native original custody. */}
   });
  });return jsi::Value::undefined();
 });
 return rt.global().getPropertyAsFunction(rt,"Promise").callAsConstructor(rt,std::move(executor));
}
class Held final:public jsi::HostObject {
 std::shared_ptr<RuntimeOwner> runtime_;std::shared_ptr<CustodySession> session_;
 const bool queryOnly_;
 public:
 Held(std::shared_ptr<RuntimeOwner> rt,std::shared_ptr<CustodySession> s,bool queryOnly=false):
  runtime_(std::move(rt)),session_(std::move(s)),queryOnly_(queryOnly){}
 jsi::Value get(jsi::Runtime& rt,const jsi::PropNameID& prop)override{
  auto name=prop.utf8(rt);
#if defined(__ANDROID__)
  if(queryOnly_&&name=="checkSubmittedNetwork")
   return jsi::Function::createFromHostFunction(rt,prop,0,[runtime=runtime_,session=session_](jsi::Runtime& rt,const jsi::Value&,const jsi::Value*,size_t n)->jsi::Value{
    if(n)throw jsi::JSError(rt,"PQ_ARGUMENTS_INVALID");
    return promise(rt,runtime,[session]{
     const bool observed=session->checkSubmittedNetwork();
     return [observed](jsi::Runtime&)->jsi::Value{return jsi::Value(observed);};
    });
   });
#endif
  const bool readOrClose=name=="queryOriginal"||name=="copyOriginalPublicOutcome"||name=="captureOriginalReview"||
                         name=="cancel"||name=="retire"||name=="join"||name=="close";
  if(!readOrClose&&(queryOnly_||(name!="signOnce"&&name!="submitSignedOnce"&&name!="restoreRegisteredEmptyOnce"&&name!="saveOriginal")))
   return jsi::Value::undefined();
  return jsi::Function::createFromHostFunction(rt,prop,0,[runtime=runtime_,session=session_,name](jsi::Runtime& rt,const jsi::Value&,const jsi::Value*,size_t n)->jsi::Value{
   if(n)throw jsi::JSError(rt,"PQ_ARGUMENTS_INVALID");
   if(name=="cancel")session->requestCancel();
   if(name=="retire"||name=="close")session->requestRetire();
   return promise(rt,runtime,[session,name]{
    bool ok=true;
    if(name=="signOnce")ok=session->signOnce();else if(name=="submitSignedOnce")ok=session->submitSignedOnce();
    else if(name=="queryOriginal")ok=session->queryOriginal();else if(name=="restoreRegisteredEmptyOnce")ok=session->restoreRegisteredEmptyOnce();
    else if(name=="saveOriginal")ok=session->saveOriginal();else if(name=="cancel")ok=session->cancel();else if(name=="retire")ok=session->retire();else if(name=="close")ok=session->close();
    auto out=session->copyProjection();
    return [out=std::move(out),ok](jsi::Runtime& rt)->jsi::Value{return publicOutcome(rt,out,ok);};
   });
  });
 }
};
}
PublicStatus readPublicStatus(){
 std::shared_ptr<RuntimeOwner> owner;{std::lock_guard<std::mutex> lock(bootMutex);owner=boot;}
 if(!owner)return {};
 PublicStatus result;result.runtime=!owner->alive.load()?PublicRuntimeState::Retaining:
  owner->ready.load()?PublicRuntimeState::Ready:PublicRuntimeState::Initializing;
 result.held=owner->worker->readPublicInventory();return result;
}
bool install(jsi::Runtime& rt,std::shared_ptr<facebook::react::CallInvoker> invoker,uint64_t* binding){
 std::lock_guard<std::mutex> lock(bootMutex);if(boot||!invoker||!binding||*binding)return false;
 const auto selected=bindings.acquire();if(!selected)return false;
 std::shared_ptr<RuntimeOwner> owner;try{owner=std::make_shared<RuntimeOwner>();}catch(...){bindings.release(selected);throw;}
 owner->runtime=&rt;owner->invoker=std::move(invoker);owner->binding=selected;boot=owner;*binding=selected;
 owner->pickerBound=picker::bindRuntime(selected);
 if(!owner->pickerBound)throw jsi::JSError(rt,"PQ_PICKER_LIFECYCLE_RETAINED");
 rt.global().setProperty(rt,"__ynxPQPendingV1",rt.global().getPropertyAsFunction(rt,"Map").callAsConstructor(rt));
 jsi::Object api(rt);
 api.setProperty(rt,"prepare",jsi::Function::createFromHostFunction(rt,jsi::PropNameID::forAscii(rt,"prepare"),2,
 [owner](jsi::Runtime& rt,const jsi::Value&,const jsi::Value* args,size_t count)->jsi::Value{
  if(!owner->alive.load()||!owner->ready.load())throw jsi::JSError(rt,"PQ_RUNTIME_CLOSED");
  if(count!=2||!args[0].isString()||!args[1].isString())throw jsi::JSError(rt,"PQ_ARGUMENTS_INVALID");
  auto reference=args[0].asString(rt).utf8(rt),mode=args[1].asString(rt).utf8(rt);
  if(reference.empty()||reference.size()>128||(mode!="transaction"&&mode!="registered-restore"&&mode!="original-query"))throw jsi::JSError(rt,"PQ_ARGUMENTS_INVALID");
#if defined(__ANDROID__)
  if(mode=="transaction")throw jsi::JSError(rt,"PQ_TRANSFER_CONSTRAINTS_REQUIRED");
#endif
  return promise(rt,owner,[owner,reference,mode]{
   auto session=owner->worker->prepare(reference,mode=="transaction"?1:mode=="registered-restore"?2:3);
   return [owner,session](jsi::Runtime& rt)->jsi::Value{return jsi::Object::createFromHostObject(rt,std::make_shared<Held>(owner,session));};
  });
 }));
#if defined(__ANDROID__)
 api.setProperty(rt,"reviewedTransferNetwork",jsi::Function::createFromHostFunction(rt,jsi::PropNameID::forAscii(rt,"reviewedTransferNetwork"),0,
 [owner](jsi::Runtime& rt,const jsi::Value&,const jsi::Value*,size_t count)->jsi::Value{
  if(count)throw jsi::JSError(rt,"PQ_ARGUMENTS_INVALID");
  if(!owner->alive.load()||!owner->ready.load())return jsi::Value::null();
  auto network=android_selection::reviewedTransferNetwork();
  if(network.empty()||!owner->alive.load())return jsi::Value::null();
  return jsi::String::createFromUtf8(rt,"0x"+network);
 }));
 api.setProperty(rt,"prepareSelectedTransfer",jsi::Function::createFromHostFunction(rt,jsi::PropNameID::forAscii(rt,"prepareSelectedTransfer"),5,
 [owner](jsi::Runtime& rt,const jsi::Value&,const jsi::Value* args,size_t count)->jsi::Value{
  if(!owner->alive.load()||!owner->ready.load())throw jsi::JSError(rt,"PQ_RUNTIME_CLOSED");
  if(count!=5)throw jsi::JSError(rt,"PQ_ARGUMENTS_INVALID");
  for(size_t i=0;i<count;++i)if(!args[i].isString())throw jsi::JSError(rt,"PQ_ARGUMENTS_INVALID");
  android_selection::TransferIntent intent{args[0].asString(rt).utf8(rt),args[1].asString(rt).utf8(rt),
    args[2].asString(rt).utf8(rt),args[3].asString(rt).utf8(rt),args[4].asString(rt).utf8(rt)};
  if(!intent.valid())throw jsi::JSError(rt,"PQ_ARGUMENTS_INVALID");
  auto selection=std::make_shared<picker::PendingSelection>();
  auto stop=jsi::Function::createFromHostFunction(rt,jsi::PropNameID::forAscii(rt,"cancelPendingSelection"),0,
   [selection](jsi::Runtime& rt,const jsi::Value&,const jsi::Value*,size_t n)->jsi::Value{
    if(n)throw jsi::JSError(rt,"PQ_ARGUMENTS_INVALID");
    selection->stop();
    return jsi::Value::undefined();
   });
  auto result=promise(rt,owner,[owner,intent,selection]{
   picker::PendingSelectionScope scope(selection);
   // Even on cancellation adopt and deliver the actual partial child for
   // normal cleanup. Never resolve early or replace a pending operation.
   auto session=owner->worker->prepareSelectedTransfer(intent);
   return [owner,session](jsi::Runtime& rt)->jsi::Value{return jsi::Object::createFromHostObject(rt,std::make_shared<Held>(owner,session));};
  });
  try{result.asObject(rt).setProperty(rt,"cancelPendingSelection",std::move(stop));}
  catch(...){selection->stop();} // preserve the original return and drain path
  return result;
 }));
 api.setProperty(rt,"prepareSelectedOriginalQuery",jsi::Function::createFromHostFunction(rt,jsi::PropNameID::forAscii(rt,"prepareSelectedOriginalQuery"),0,
 [owner](jsi::Runtime& rt,const jsi::Value&,const jsi::Value*,size_t count)->jsi::Value{
  if(count)throw jsi::JSError(rt,"PQ_ARGUMENTS_INVALID");
  if(!owner->alive.load()||!owner->ready.load())throw jsi::JSError(rt,"PQ_RUNTIME_CLOSED");
  return promise(rt,owner,[owner]{
   auto session=owner->worker->prepareSelectedOriginalQuery();
   return [owner,session](jsi::Runtime& rt)->jsi::Value{return jsi::Object::createFromHostObject(rt,std::make_shared<Held>(owner,session,true));};
  });
 }));
#endif
 api.setProperty(rt,"assertRuntimeCurrent",jsi::Function::createFromHostFunction(rt,jsi::PropNameID::forAscii(rt,"assertRuntimeCurrent"),0,
 [owner](jsi::Runtime& rt,const jsi::Value&,const jsi::Value*,size_t n)->jsi::Value{
  if(n)throw jsi::JSError(rt,"PQ_ARGUMENTS_INVALID");if(!owner->alive.load()||!owner->ready.load())throw jsi::JSError(rt,"PQ_RUNTIME_CLOSED");return jsi::Value::undefined();
 }));
 api.setProperty(rt,"requestAppRetire",jsi::Function::createFromHostFunction(rt,jsi::PropNameID::forAscii(rt,"requestAppRetire"),0,
 [owner](jsi::Runtime& rt,const jsi::Value&,const jsi::Value*,size_t n)->jsi::Value{
  if(n)throw jsi::JSError(rt,"PQ_ARGUMENTS_INVALID");if(!requestInvalidate(owner->binding))throw jsi::JSError(rt,"PQ_RUNTIME_CLOSED");return jsi::Value::undefined();
 }));
 rt.global().setProperty(rt,"__ynxPQCustodyV1",std::move(api));owner->ready.store(true);return true;
}
bool requestInvalidate(uint64_t binding){
 std::shared_ptr<RuntimeOwner> owner;{std::lock_guard<std::mutex> lock(bootMutex);
  if(bindings.alreadyClosed(binding))return true;
  if(!bindings.selected(binding)||!boot||boot->binding!=binding)return false;
  owner=boot;owner->alive=false;}
 picker::retireRuntime(binding);owner->worker->requestRetire();return true;
}
bool invalidate(uint64_t binding){
 if(!requestInvalidate(binding))return false;
 std::shared_ptr<RuntimeOwner> owner;{std::lock_guard<std::mutex> lock(bootMutex);
  if(bindings.alreadyClosed(binding))return true;
  if(!bindings.selected(binding)||!boot||boot->binding!=binding)return false;owner=boot;}
 // If cleanup fails keep boot + worker alive with all original debt. A second
 // native invalidation can drain it; a replacement JS runtime cannot steal it.
 if(!owner->worker->shutdown())return false;
 if(owner->pickerBound&&!picker::releaseRuntime(binding))return false;
 std::lock_guard<std::mutex> lock(bootMutex);if(boot==owner){boot.reset();bindings.release(binding);}return true;
}
}
