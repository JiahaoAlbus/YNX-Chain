// Never linked with the operator. No Android identity or issuer emulation.
// Both internal routines are exercised on ordinary private POSIX descriptors.
#include "../Installation.cpp"
#include "DirectoryReceipt.cpp"
#include "platform-digest.PUBLIC.hpp"
#include <cassert>
#include <iostream>

using namespace ynx::mobilepq;
namespace first = first_directory;
std::string sha(const std::string& bytes) {
    uint8_t hash[32]{};
    assert(!os43::platformSHA256(reinterpret_cast<const uint8_t*>(bytes.data()), bytes.size(), hash));
    std::string hex;
    for (auto b : hash) {
        constexpr char digits[] = "0123456789abcdef";
        hex += digits[b >> 4];
        hex += digits[b & 15];
    }
    return hex;
}
int main(int argc, char** argv) {
    assert(argc == 2 && geteuid() && getegid());
    const int parent = open(argv[1], O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
    struct stat p{};
    assert(parent >= 0 && !fstat(parent, &p));
    const directories::ApplicationDirectoryIdentity root{uint64_t(p.st_dev), uint64_t(p.st_ino), p.st_uid, p.st_gid};
    auto h = [](char c){ return std::string(64,c); };
    auto lines = "YNX2-RELEASE 2 100 " + h('1') + " " + h('2') + " " + h('3') + " " + h('4') +
        "\nYNX2-ORIGINAL " + h('5') + " " + h('6') + " " + h('7') +
        "\nYNX2-EVIDENCE " + h('8') + " " + h('9') + " " + h('a') + " " + h('b') + " " + h('c') +
        "\nYNX2-AUTH-COMPARE " + h('d') + " 2\n";
    first::Scope scope{h('7'),sha("YNX2-EVIDENCE-COMPARISON/v1\n"+lines),"",h('e'),h('f'),h('a'),
                       "PUBLIC",{"Source", "Journal", "Slot"}};
    assert(!commission::location(scope.requestSHA256,root,geteuid(),getegid(),scope.installationSHA256));
    std::string packet, bytes = "clear";
    assert(!first::format(scope,root,packet));
    auto changed = root;
    ++changed.inode;
    assert(first::format(scope,changed,bytes) == directories::changed && bytes.empty());
    auto bad = scope;
    bad.locators[0] = "../path";
    assert(first::format(bad,root,bytes) == directories::invalid && bytes.empty());
    bad = scope;
    bad.requestSHA256 = h('8');
    assert(first::format(bad,root,bytes) == directories::changed && bytes.empty());
    std::cout << lines << "YNX2-DIRECTORY-SCOPE " << scope.networkID << " " << scope.rootSHA256 << " "
              << scope.registrySHA256 << " PUBLIC Source Journal Slot\nYNX2-LOCATION "
              << scope.installationSHA256 << " " << geteuid() << " " << getegid() << "\n" << packet;

    first::ArchivedMeasurement saved{};
    saved.packetSHA256 = sha(packet);
    const auto recheck = [&](const first::ArchivedMeasurement& record) {
        first::Originals holder;
        commission::Roles held;
        int rc = holder.open(parent, scope, packet, record, held);
        if (!rc) rc = commission::measureHeld(parent,held,bytes,&scope.requestSHA256);
        if (!rc) rc = first::match(bytes,record.boundReceiptSHA256);
        assert(!holder.close() && !holder.close());
        for (auto& role : held) if (role.fd >= 0) assert(fcntl(role.fd,F_GETFD) == -1 && errno == EBADF);
        return rc;
    };
    assert(recheck(saved) == directories::invalid);
    commission::Roles initial;
    std::array<std::string,3> leaves;
    for (unsigned i=0; i<3; ++i) {
        assert(!mkdirat(parent,"fresh",0700));
        int fd = openat(parent,"fresh",O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);
        struct stat s{};
        assert(fd >= 0 && !fstat(fd,&s));
        saved.roles[i] = {uint64_t(s.st_dev),uint64_t(s.st_ino)};
        leaves[i] = "ynx-pq-" + std::to_string(i+1) + "-" + std::to_string(s.st_dev) + "-" + std::to_string(s.st_ino);
        assert(!renameat(parent,"fresh",parent,leaves[i].c_str()));
        initial[i] = {fd,scope.locators[i]};
    }
    assert(!commission::measureHeld(parent,initial,bytes,&scope.requestSHA256));
    saved.boundReceiptSHA256 = sha(bytes);
    for (auto& r : initial) assert(!close(r.fd));
    assert(!recheck(saved));
    assert(!recheck(saved));
    auto mismatch = saved;
    mismatch.roles[2] = mismatch.roles[1];
    assert(recheck(mismatch) == directories::invalid);
    mismatch = saved;
    mismatch.packetSHA256 = h('8');
    assert(recheck(mismatch) == directories::changed);
    mismatch = saved;
    mismatch.boundReceiptSHA256 = h('9');
    assert(recheck(mismatch) == directories::changed);
    assert(!renameat(parent,leaves[2].c_str(),parent,"former"));
    assert(recheck(saved) == directories::notSupplied);
    assert(!symlinkat("former",parent,leaves[2].c_str()));
    assert(recheck(saved) != 0);
    assert(!unlinkat(parent,leaves[2].c_str(),0));
    assert(!mkdirat(parent,leaves[2].c_str(),0700));
    assert(recheck(saved) == directories::changed);
    assert(!close(parent));
}
