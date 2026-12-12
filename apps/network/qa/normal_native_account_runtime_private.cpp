#include "normal_native_account_runtime_private.hpp"
#include <chrono>
#include <mutex>
#include <thread>

#if !defined(YNX_NETWORK_QUALIFIED_NORMAL_NATIVE_HOST) || !defined(YNX_NETWORK_FRESH_SCOPE_BROKER)
#error "The actual account runtime requires the independent qualified fresh-scope profile"
#endif

namespace ynx::network::normalruntime {
namespace {
namespace auth=ynx::auth::mobile::receipt;
namespace code=ynx::core::mobile::registered;
struct State {
 std::mutex mutex;
 std::thread::id actor;
 bool entered=false,retireSelected=false,closeSelected=false,joinSelected=false;
 std::shared_ptr<auth::RegisteredAccountReceipt>receipt;
 Observation observed;
};
// UNKNOWN custody survives this function returning. main's abnormal exit and
// the original parent's sole Wait are separate physical fault observations;
// neither is a graceful receipt/SDK close acknowledgement.
State&state(){static auto*s=new State;return*s;}
void remember(code::Failure&first,code::Failure value){if(value.present&&!first.present)first=value;}
void backendFailure(State&s,normalnative::Outcome failure){
 std::lock_guard<std::mutex>lock(s.mutex);
 if(!s.observed.backendFailure.failed())s.observed.backendFailure=failure;
 if(s.observed.localFailure==Failure::None)s.observed.localFailure=Failure::BackendFailure;
}
void cleanup(State&s)noexcept{
 auto receipt=s.receipt;
 if(!receipt){std::lock_guard<std::mutex>lock(s.mutex);s.observed.receiptPhysicallyClosed=true;s.observed.phase=Phase::Closed;return;}
 {std::lock_guard<std::mutex>lock(s.mutex);s.observed.phase=Phase::Retiring;}
 if(!s.retireSelected){s.retireSelected=true;auth::retireOriginalReceipt(receipt);}
 {std::lock_guard<std::mutex>lock(s.mutex);s.observed.phase=Phase::Draining;}
 // Each selected close is invoked once. Join may advance only this original
 // unfinished close. No acquisition, OPEN, READ or frame replay occurs here.
 if(!s.closeSelected){
  s.closeSelected=true;auto failure=auth::closeOriginalReceipt(receipt);
  std::lock_guard<std::mutex>lock(s.mutex);remember(s.observed.cleanupFailure,failure);
 }
 bool closed=auth::originalReceiptClosed(receipt);
 if(!closed&&!s.joinSelected){
  s.joinSelected=true;auto failure=auth::joinOriginalReceipt(receipt);
  {std::lock_guard<std::mutex>lock(s.mutex);remember(s.observed.cleanupFailure,failure);}
  closed=auth::originalReceiptClosed(receipt);
 }
 if(closed){
  // A true physical Closed may coexist with an original failure (including
  // present/code0). Preserve the failure; do not mistake it for pending debt.
  {std::lock_guard<std::mutex>lock(s.mutex);s.observed.receiptPhysicallyClosed=true;s.observed.receiptHeld=false;s.observed.phase=Phase::Closed;}
  s.receipt.reset();
 }else{
  std::lock_guard<std::mutex>lock(s.mutex);s.observed.phase=Phase::Unknown;
  if(s.observed.localFailure==Failure::None)s.observed.localFailure=Failure::ReceiptDrainUnknown;
 }
}
bool pollStop(State&s)noexcept{
 // Only a LOCAL I/O polling limit. It never changes an Auth Source deadline.
 const auto observed=normalnative::pollOriginalFreshStop(std::chrono::steady_clock::now()+std::chrono::milliseconds(20));
 if(observed.failure.failed()){backendFailure(s,observed.failure);return false;}
 if(observed.requested){std::lock_guard<std::mutex>lock(s.mutex);s.observed.stopRequested=true;}
 return true;
}
bool stopping(State&s){std::lock_guard<std::mutex>lock(s.mutex);return s.observed.stopRequested;}
void classify(State&s,bool ready,bool notReady,code::Failure failure,code::Failure pending)noexcept{
 std::lock_guard<std::mutex>lock(s.mutex);remember(s.observed.firstFailure,failure);
 s.observed.readyHistorical=ready&&!failure.present;
 s.observed.notReadyHistorical=notReady&&!failure.present;
 s.observed.pendingCause=pending;
 if(!failure.present&&(!s.receipt||ready==notReady||(!ready&&!pending.present))){
  if(s.observed.localFailure==Failure::None)s.observed.localFailure=s.receipt?Failure::InvalidReadiness:Failure::MissingReceipt;
 }
 s.observed.phase=s.observed.readyHistorical?Phase::HoldingReady:Phase::HoldingNotReady;
}
bool failed(State&s){std::lock_guard<std::mutex>lock(s.mutex);return s.observed.firstFailure.present||s.observed.localFailure!=Failure::None;}
}
Observation originalAccountRuntimeObservation()noexcept{
 auto&s=state();std::lock_guard<std::mutex>lock(s.mutex);return s.observed;
}
}

namespace ynx::network::normalnative::qualified {
int runOriginalNativeAccountHost()noexcept{
 using namespace normalruntime;
 auto&s=state();
 {std::lock_guard<std::mutex>lock(s.mutex);
  if(s.entered)return 84;
  s.entered=true;s.actor=std::this_thread::get_id();s.observed.phase=Phase::Acquiring;
 }
 // The original backend owns the selected profile/capture. A temporary loan
 // checks it but is returned before STOP's zero-loan acknowledgement gate.
 auto borrowed=borrowOriginalNormalNativeBackend();
 if(borrowed.failure.failed()||!borrowed.owner){backendFailure(s,borrowed.failure);return 83;}
 auto current=borrowed.owner->current();auto returned=borrowed.owner->close();
 if(current.failed()||returned.failed()){backendFailure(s,current.failed()?current:returned);return 83;}
 if(!pollStop(s))return 83;
 if(!stopping(s)){
  {std::lock_guard<std::mutex>lock(s.mutex);s.observed.acquisitionSelected=true;}
  // Existing Auth normal constructor creates/retains its genuine opaque Source
  // internally. This runtime never reads or constructs OriginalEngineSource.
  auto acquired=auth::acquireOriginalRegisteredAccountReceipt();
  s.receipt=std::move(acquired.owner); // paired partial BEFORE failure inspection
  {std::lock_guard<std::mutex>lock(s.mutex);s.observed.receiptHeld=bool(s.receipt);}
  classify(s,acquired.ready,!acquired.ready&&!acquired.failure.present,acquired.failure,acquired.pendingCause);
  if(!failed(s)&&acquired.ready){
   // One explicit read on the SAME captured receipt. A NotReady outcome is
   // retained; no background/read polling loop or replacement Source follows.
   {std::lock_guard<std::mutex>lock(s.mutex);s.observed.publicReadSelected=true;}
   auth::ReceiptDATA original;
   auto read=auth::readOriginalReceipt(s.receipt,original);
   classify(s,read.ready,read.notReady,read.failure,read.pendingCause);
  }
  if(failed(s))cleanup(s);
 }
 // Auth/SDK functions are synchronous original-actor calls. STOP is observed
 // before/after them, not claimed to interrupt an in-flight SDK call. Original
 // parent bounded UNKNOWN/reap remains the failure boundary for blocked I/O.
 while(!stopping(s)){
  if(!pollStop(s)){cleanup(s);return 83;}
  if(!stopping(s))std::this_thread::sleep_for(std::chrono::milliseconds(2));
 }
 cleanup(s);
 if(!originalAccountRuntimeObservation().receiptPhysicallyClosed)return 82;
 auto acknowledged=acknowledgeOriginalFreshStop();
 if(acknowledged.failed()){backendFailure(s,acknowledged);return 82;}
 {std::lock_guard<std::mutex>lock(s.mutex);s.observed.stopAcknowledged=true;}
 return failed(s)?81:0;
}
}
