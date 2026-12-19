#pragma once
#include <array>
#include <cstdint>
#include <string>

namespace ynx::mobilepq::first_directory {
// Private deployment operator data. No paths, process identity overrides,
// constructor of privileges or caller-supplied verdicts.
struct Scope {
    std::string requestSHA256, evidenceComparisonSHA256, installationSHA256;
    std::string networkID, rootSHA256, registrySHA256, sourceId;
    std::array<std::string, 3> locators;  // Source, journal, slot, in this order.
};
struct ArchivedMeasurement {
    struct Id { uint64_t device, inode; };
    std::array<Id, 3> roles;
    std::string packetSHA256, boundReceiptSHA256;
};
#ifdef __ANDROID__
// Both calls produce comparison DATA only. Zero is not a commission.
__attribute__((visibility("hidden"))) int pending(const Scope&, std::string& packet) noexcept;
__attribute__((visibility("hidden"))) int compareOriginal(const Scope&, const ArchivedMeasurement&,
                                                         std::string& boundReceipt) noexcept;
#endif
}
