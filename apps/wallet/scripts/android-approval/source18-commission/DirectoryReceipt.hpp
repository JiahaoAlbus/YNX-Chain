#pragma once
#include <array>
#include <string>

namespace ynx::mobilepq::commission {
// Private native operator code only. The independent installer already owns
// these directory descriptors and the Root locators. No fd ownership transfer.
struct Role {
 int fd=-1;
 std::string locator;
};
using Roles=std::array<Role,3>; // Source, original journal, registered slot.
#ifdef __ANDROID__
__attribute__((visibility("hidden"))) int measureInstalled(const Roles&,std::string& receipt) noexcept;
#endif
}

#ifdef __ANDROID__
namespace ynx::mobilepq::commission {
// The independent installer has already retained the request SHA-256 from
// the original issuer. The caller cannot supply a path, package or identity.
__attribute__((visibility("hidden"))) int measureForRequest(const Roles&,const std::string& requestSHA256,
                                                           std::string& boundReceipt) noexcept;
}
#endif
