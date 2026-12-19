#include "Installation.hpp"
#include "AndroidOriginalDirectory.h"
#include "SelectedAppDirectoryPrivate.h"
#include "DirectoryReceipt.hpp"
#include "OS43Private.h"

namespace ynx::mobilepq::first_directory {
namespace {
namespace d = directories;
constexpr char package[] = "com.ynxweb4.wallet";
constexpr char alnum[] = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
bool token(const std::string& s) {
    return !s.empty() && s.size() <= 128 &&
           s.find_first_not_of(std::string(alnum) + "._:-") == std::string::npos;
}
bool digest(const std::string& s) {
    return s.size() == 64 && s.find_first_not_of("0123456789abcdef") == std::string::npos &&
           s.find_first_not_of('0') != std::string::npos;
}
int match(const std::string& bytes, const std::string& expected) {
    if (!digest(expected)) return d::invalid;
    uint8_t raw[32]{};
    if (os43::platformSHA256(reinterpret_cast<const uint8_t*>(bytes.data()), bytes.size(), raw)) return d::io;
    constexpr char digits[] = "0123456789abcdef";
    for (size_t i = 0; i < sizeof(raw); ++i)
        if (digits[raw[i] >> 4] != expected[2*i] || digits[raw[i] & 15] != expected[2*i+1]) return d::changed;
    return d::ok;
}

// Internal linkage; the actual input identity is exclusively the borrowed CE
// Context and the effective uid/gid, never an identity in a service message.
int format(const Scope& s, const d::ApplicationDirectoryIdentity& root, std::string& out) {
    out.clear();
    if (!digest(s.requestSHA256) || !digest(s.evidenceComparisonSHA256) ||
        !digest(s.networkID) || !digest(s.rootSHA256) || !digest(s.registrySHA256) ||
        !token(s.sourceId)) return d::invalid;
    for (const auto& name : s.locators)
        if (!token(name) || name.find_first_of(alnum) != 0) return d::invalid;
    const auto uid = geteuid();
    const auto gid = getegid();
    if (!uid || !gid || uid != root.uid || !root.device || !root.inode) return d::changed;
    const auto owner = std::to_string(uid) + " " + std::to_string(gid);
    const auto installation = std::string("YNX-ANDROID-REQUEST-LOCATION/v1\n") + package + "\n" +
        s.requestSHA256 + "\n" + owner + " " + std::to_string(root.device) + " " +
        std::to_string(root.inode) + " " + std::to_string(root.gid) + "\n";
    if (auto rc = match(installation, s.installationSHA256)) return rc;
    out = std::string("YNX-ANDROID-FIRST-DIRECTORIES-REQUEST/v1\n") + package + "\n" +
        s.requestSHA256 + " " + s.evidenceComparisonSHA256 + " " + s.installationSHA256 + "\n" +
        s.networkID + " " + s.rootSHA256 + " " + s.registrySHA256 + " " + s.sourceId + "\n" +
        owner + "\n1 source " + s.locators[0] + "\n2 journal " + s.locators[1] + "\n3 slot " + s.locators[2] + "\n";
    return d::ok;
}

// Reopen ONLY the three already recorded objects and retain these private
// owner FDs until the independent second measurement finishes. An interrupted
// or missing archive cannot be completed by examining the device.
class Originals final {
    android_selection::Physical physical;
public:
    int open(int parent, const Scope& s, const std::string& packet, const ArchivedMeasurement& record,
             commission::Roles& held) {
        if (!digest(record.boundReceiptSHA256)) return d::invalid;
        if (auto rc = match(packet, record.packetSHA256)) return rc;
        for (size_t i = 0; i < record.roles.size(); ++i) {
            const auto& id = record.roles[i];
            if (!id.device || !id.inode) return d::invalid;
            for (size_t j = 0; j < i; ++j)
                if (id.device == record.roles[j].device && id.inode == record.roles[j].inode) return d::invalid;
        }
        for (size_t i = 0; i < record.roles.size(); ++i) {
            const auto& id = record.roles[i];
            if (auto rc = physical.openRole(parent, i+1, s.locators[i], id.device, id.inode,
                                            geteuid(), getegid())) return rc;
            held[i] = {physical.dirs[i].directory_fd, s.locators[i]};
        }
        return d::ok;
    }
    int close() { return physical.close(); }
};

#ifdef __ANDROID__
int inspect(const Scope& s, const ArchivedMeasurement* record, std::string& out) noexcept {
    out.clear();
    std::unique_ptr<d::NativeApplicationDirectory> owner;
    Originals originals;
    std::string result;
    auto checkPackage = []() -> int {
        std::string id;
        if (auto rc = d::androidApplicationId(id)) return rc;
        return id == package ? d::ok : d::changed;
    };
    auto read = [&]() -> int {
        if (auto rc = checkPackage()) return rc;
        if (auto rc = d::NativeApplicationDirectory::acquire(owner)) return rc;
        int parent = -1;
        d::ApplicationDirectoryIdentity identity{};
        if (auto rc = owner->borrowForNativeInventory(parent, identity)) return rc;
        std::string packet;
        if (auto rc = format(s, identity, packet)) return rc;
        if (record) {
            commission::Roles held;
            if (auto rc = originals.open(parent, s, packet, *record, held)) return rc;
            if (auto rc = owner->current()) return rc;
            if (auto rc = commission::measureForRequest(held, s.requestSHA256, result)) return rc;
            if (auto rc = match(result, record->boundReceiptSHA256)) return rc;
        } else result = packet;
        if (auto rc = checkPackage()) return rc;
        if (auto rc = owner->current()) return rc;
        std::string again;
        if (auto rc = format(s, identity, again)) return rc;
        return again == packet ? d::ok : d::changed;
    };
    int status = d::io;
    try { status = read(); } catch (...) { /* Observe partial owners too. */ }
    const int child = originals.close();
    if (!status) status = child;
    if (owner) {
        const int parent = owner->close();
        if (!status) status = parent ? parent : owner->isClosed() ? d::ok : d::debt;
    }
    if (!status) out.swap(result);
    return status;
}
#endif
}
#ifdef __ANDROID__
int pending(const Scope& s, std::string& packet) noexcept { return inspect(s, nullptr, packet); }
int compareOriginal(const Scope& s, const ArchivedMeasurement& record, std::string& result) noexcept {
    return inspect(s, &record, result);
}
#endif
}
