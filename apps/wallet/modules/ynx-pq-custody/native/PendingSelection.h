#pragma once
#include <atomic>
#include <memory>
#include <utility>

namespace ynx::mobilepq::picker {
// One pending Android selection, before the real held operation reaches JS.
// This object can only revoke. No application, account, operation identifier,
// permission or native handle crosses the bridge. Tickets pin their own
// instance even if their physical dismissal outlives the selection call.
class PendingSelection final {
 std::atomic<bool> stopped_{false};
 public:
 bool stopped()const noexcept{return stopped_.load();}
 void stop()noexcept;
};

class PendingSelectionScope final {
 inline static thread_local std::shared_ptr<PendingSelection> bound_;
 std::shared_ptr<PendingSelection> previous_;
 public:
 explicit PendingSelectionScope(std::shared_ptr<PendingSelection> selection)noexcept
  :previous_(std::exchange(bound_,std::move(selection))){}
 ~PendingSelectionScope(){bound_=std::move(previous_);}
 PendingSelectionScope(const PendingSelectionScope&)=delete;
 PendingSelectionScope& operator=(const PendingSelectionScope&)=delete;
 static std::shared_ptr<PendingSelection> bound()noexcept{return bound_;}
 static bool stopped()noexcept{return bound_&&bound_->stopped();}
};
}
