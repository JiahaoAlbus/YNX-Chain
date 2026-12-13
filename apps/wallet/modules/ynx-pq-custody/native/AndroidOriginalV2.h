#pragma once
#include "ProtectedMobilePQ.h"
#include "AndroidGateway.h"
#include <string>
#include <vector>

namespace ynx::mobilepq::original {
using Buffer = std::vector<uint8_t>;
// Borrowed only on the capture actor for one synchronous primitive. The
// descriptor stays owned by the registered directory loan. No JSI inputs.
// Different C++ ABI name prevents linking the old, shorter Auth context.
struct ReadbackContext {
 int fd=-1;
 uint64_t device=0,inode=0,chain=0;
 Buffer network,owner,pkA,pkB,outerMember;
 YNXMobilePQSpan operation{},review{},message{},policy{},version{},height{};
 gateway::Destination readback;
};
using Context=ReadbackContext;
inline bool supportedID(const std::string& id) {
 return !id.empty() && id.size()<=128 &&
  id.find_first_not_of("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-")==std::string::npos;
}
// These are private to the rebuilt Auth + Wallet shared object.
__attribute__((visibility("hidden"))) int32_t
 transactionOriginal(YNXMobilePQCapture*,uint64_t signOwner,Context&);
__attribute__((visibility("hidden"))) int32_t
 signOriginalV2(YNXMobilePQCapture*,uint64_t signOwner);
__attribute__((visibility("hidden"))) int32_t
 readOriginalV2(YNXMobilePQCapture*,Buffer& member,bool& allowRetainedSubmission,gateway::Destination&,Buffer& operation);
}
