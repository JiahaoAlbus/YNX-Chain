// PUBLIC control harness only. Production never links this TU. The PUBLIC
// build defines an opaque RECEIPT boundary with no OriginalEngineSource body,
// Root/profile registration, SDK reader or account. The separate actual build
// links the real immutable Auth/Native bodies and their empty reviewed rows.
#include "normal_native_account_runtime_private.hpp"
#include <cstdio>
#include <cstring>
#include <thread>
#include <unistd.h>

namespace launch=ynx::network::current4launch;
namespace normal=ynx::network::normalnative;
namespace runtime=ynx::network::normalruntime;
namespace receipt=ynx::auth::mobile::receipt;
static launch::IndependentImages publicPins;
static std::string mode;
static bool profileSelected=false,profileRetired=false,profileClosed=false;
static const auto actor=std::this_thread::get_id();
static bool pin(const char*s,std::array<uint8_t,32>&out){
 if(strlen(s)!=64)return false;
 for(size_t i=0;i<32;i++){auto hex=[](char c){return c>='0'&&c<='9'?c-'0':c>='a'&&c<='f'?c-'a'+10:-1;};int a=hex(s[i*2]),b=hex(s[i*2+1]);if(a<0||b<0)return false;out[i]=uint8_t(a*16+b);}return true;
}
namespace ynx::network::normalnative::qualified {
Outcome readOriginalNormalHostProfile(Profile&out)noexcept{
 if(actor!=std::this_thread::get_id()||profileSelected)return{Failure::StartupFailed,{}};
 profileSelected=true;out.independentlyExpectedImages=publicPins;return{};
}
Outcome assertOriginalNormalHostProfileCurrent()noexcept{
 if(actor!=std::this_thread::get_id())return{Failure::WrongActor,{}};
 if(!profileSelected||profileRetired||profileClosed)return{Failure::StartupFailed,{}};return{};
}
Outcome retireOriginalNormalHostProfile()noexcept{
 if(actor!=std::this_thread::get_id())return{Failure::WrongActor,{}};
 profileRetired=true;return{};
}
Outcome closeOriginalNormalHostProfile()noexcept{
 if(actor!=std::this_thread::get_id())return{Failure::WrongActor,{}};
 profileRetired=true;profileClosed=true;return{};
}
}

#ifdef YNX_PUBLIC_RUNTIME_RECEIPT_BOUNDARY
namespace ynx::auth::mobile::receipt {
class RegisteredAccountReceipt final {public:bool retired=false,closed=false;};
static size_t acquisitions=0,reads=0,closes=0,joins=0;
ReceiptAcquisition acquireOriginalRegisteredAccountReceipt()noexcept{
 ++acquisitions;ReceiptAcquisition out;out.owner=std::make_shared<RegisteredAccountReceipt>();out.pendingCause={true,0};return out;
}
ynx::core::mobile::registered::ReadResult readOriginalReceipt(const std::shared_ptr<RegisteredAccountReceipt>&,ReceiptDATA&)noexcept{++reads;return{false,{},true,{true,0}};}
void retireOriginalReceipt(const std::shared_ptr<RegisteredAccountReceipt>&p)noexcept{p->retired=true;}
ynx::core::mobile::registered::Failure closeOriginalReceipt(const std::shared_ptr<RegisteredAccountReceipt>&p)noexcept{
 ++closes;if(mode=="public-unknown")return{true,0};p->closed=true;return{};
}
ynx::core::mobile::registered::Failure joinOriginalReceipt(const std::shared_ptr<RegisteredAccountReceipt>&)noexcept{++joins;return{true,0};}
bool originalReceiptClosed(const std::shared_ptr<RegisteredAccountReceipt>&p)noexcept{return p->closed;}
}
#endif

int main(int argc,char**argv){
 if(argc!=6||!pin(argv[2],publicPins.parentCreator)||!pin(argv[3],publicPins.coreChild)||!pin(argv[4],publicPins.nativeChild))return 90;
 mode=argv[5];
 if(!strcmp(argv[1],"core")){
  auto captured=launch::captureOriginalLaunch(launch::Role::CoreProducer,publicPins,std::chrono::steady_clock::now()+std::chrono::seconds(10));
  if(!captured.owner||captured.failure!=launch::Failure::None)return 91;
  sleep(20);return 0;
 }
 if(strcmp(argv[1],"native"))return 92;
#ifdef YNX_PUBLIC_RUNTIME_RECEIPT_BOUNDARY
 if(mode!="public-notready"&&mode!="public-unknown")return 93;
#else
 if(mode!="actual-root-empty")return 93;
#endif
 if(normal::startupOriginalNormalNativeBackend().failed())return 94;
 std::thread observer([]{
  const auto until=std::chrono::steady_clock::now()+std::chrono::seconds(10);
  while(std::chrono::steady_clock::now()<until){
   auto observed=runtime::originalAccountRuntimeObservation();
   const bool ready=mode=="actual-root-empty"?
    observed.acquisitionSelected&&observed.firstFailure.present&&observed.receiptPhysicallyClosed:
    observed.phase==runtime::Phase::HoldingNotReady&&observed.notReadyHistorical&&observed.receiptHeld;
   if(ready){printf("PUBLIC_NORMAL_ACCOUNT_RUNTIME_%s_READY_FOR_STOP_NOT_ROOT\n",mode.c_str());fflush(stdout);return;}
   std::this_thread::sleep_for(std::chrono::milliseconds(2));
  }
 });
 const int result=normal::qualified::runOriginalNativeAccountHost();observer.join();
 const auto observed=runtime::originalAccountRuntimeObservation();
 if(!observed.acquisitionSelected||!observed.stopRequested||observed.rootAdmission||observed.sourceAdmission||!observed.historicalOnly)return 95;
#ifdef YNX_PUBLIC_RUNTIME_RECEIPT_BOUNDARY
 if(receipt::acquisitions!=1||receipt::reads||receipt::closes!=1||!observed.pendingCause.present||observed.pendingCause.code)return 96;
#endif
 if(mode=="public-unknown"){
  if(result!=82||observed.stopAcknowledged||observed.receiptPhysicallyClosed||!observed.receiptHeld||observed.phase!=runtime::Phase::Unknown||!observed.cleanupFailure.present||observed.cleanupFailure.code)return 97;
#ifdef YNX_PUBLIC_RUNTIME_RECEIPT_BOUNDARY
  if(receipt::joins!=1)return 98;
#endif
  puts("PUBLIC_NORMAL_ACCOUNT_RUNTIME_public-unknown_UNKNOWN_RETAINED_NO_ACK_NOT_ROOT");fflush(stdout);
  // Harness retains the ORIGINAL process/owner for the parent's bounded
  // UNKNOWN/reap control. This is not main's abnormal exit policy or an ACK.
  sleep(15);return 82;
 }
 if(!observed.stopAcknowledged||!observed.receiptPhysicallyClosed||observed.receiptHeld)return 99;
 if(mode=="actual-root-empty"){
  if(result!=81||!observed.firstFailure.present||observed.firstFailure.code!=11602||observed.readyHistorical)return 100;
 }else if(result||observed.firstFailure.present||observed.readyHistorical||!observed.notReadyHistorical)return 101;
 if(normal::closeOriginalNormalNativeBackend().failed())return 102;
 printf("PUBLIC_NORMAL_ACCOUNT_RUNTIME_%s_STOP_ACK_DRAINED_NOT_ROOT\n",mode.c_str());fflush(stdout);sleep(1);return 0;
}
