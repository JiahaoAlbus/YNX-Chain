#pragma once
#include "normal_native_backend_private.hpp"
#include <MobileRegisteredReceiptPrivate.hpp>

namespace ynx::network::normalruntime {
enum class Phase { NotEntered, Acquiring, HoldingReady, HoldingNotReady,
                   Retiring, Draining, Closed, Unknown };
enum class Failure { None, AlreadyEntered, WrongActor, MissingReceipt,
                     InvalidReadiness, ReceiptDrainUnknown, BackendFailure };
// Historical local observation only. This copy grants no Source/Root/account
// permission and exposes no receipt, Source pointer, engine selector or key.
struct Observation {
 Phase phase=Phase::NotEntered;
 Failure localFailure=Failure::None;
 ynx::core::mobile::registered::Failure firstFailure{},pendingCause{},cleanupFailure{};
 normalnative::Outcome backendFailure;
 bool acquisitionSelected=false,publicReadSelected=false;
 bool readyHistorical=false,notReadyHistorical=false,receiptHeld=false;
 bool stopRequested=false,receiptPhysicallyClosed=false,stopAcknowledged=false;
 bool historicalOnly=true,rootAdmission=false,sourceAdmission=false;
};
Observation originalAccountRuntimeObservation()noexcept;
}

namespace ynx::network::normalnative::qualified {
// Actual normal actor entry. Uses Auth's existing ZERO-input protected receipt
// producer once; no caller Source, provider, callback or environment selection.
// A NotReady owner stays held without automatic read/reacquisition. STOP only
// acknowledges actual same-owner local drain; UNKNOWN is never replayed.
int runOriginalNativeAccountHost()noexcept;
}
