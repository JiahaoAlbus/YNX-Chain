"""Prepare the verifier executable for the Wallet client's fixed Native image.
The existing (larger) Node in the three service roles is never replaced.
"""
from __future__ import annotations
import hashlib
import json
import os
from pathlib import Path
import stat
import struct
import subprocess
import sys

ORIGINAL = "af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd"
STRIP = Path("/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/strip")
TOOLS = {
    STRIP: "5f346546479473779c24fbf9935f86238c47268fbc470a5ff2ddb89c3db071ab",
    Path("/usr/bin/codesign"): "87d4ed220cc19af62fbac6a82c7689a8a42af3f42409a21f59930b909e345128",
}
OUTPUT = "1c6dee99e70ad0e55d096c411514537ab04cfdc14adafba68ee8ca8c994eebb6"
LIMIT = 134217728
SDK = {
    "original-auth-identity-source-authority.mm": "ee32d4179adb3a3a4687a9f40aabf4e756fe71ceabf5ae33f4f1c087ab77dd2f",
    "original-product-device-v4-registered-finalization-source.inc.mm": "fd696d6dc683003c2abb32e30dc52b8101bca094dedea17d7bc97191051af5e4",
}
ENV = {"PATH": "/usr/bin:/bin", "LC_ALL": "C", "HOME": "/var/empty", "TZ": "UTC"}

def check(condition, code):
    if not condition:
        raise ValueError(code)

def digest(data):
    return hashlib.sha256(data).hexdigest()

def stable(p, maximum=150000000, *, private=False):
    check(p.is_absolute() and p == p.resolve(strict=True), "CLIENT_PATH")
    flags = os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW | os.O_NONBLOCK
    fd = os.open(p, flags)
    def identity(s):
        return s.st_dev, s.st_ino, s.st_size, s.st_nlink, s.st_uid, s.st_gid, s.st_mode, s.st_mtime_ns, s.st_ctime_ns
    with os.fdopen(fd, "rb") as source:
        s = os.fstat(fd)
        check(stat.S_ISREG(s.st_mode) and 0 < s.st_size <= maximum and not (s.st_mode & 0o022), "CLIENT_FILE")
        if private:
            check(s.st_uid == os.getuid() and s.st_nlink == 1, "CLIENT_OWNER")
        data = source.read(maximum + 1)
        check(len(data) == s.st_size and identity(s) == identity(os.fstat(fd)) == identity(p.lstat()), "CLIENT_CHANGED")
        return data

def invoke(*args):
    return subprocess.run(args, cwd="/", env=ENV, check=True, timeout=45,
                          stdin=subprocess.DEVNULL, capture_output=True).stdout

def pin_inputs(node, sdk):
    original = stable(node, private=True)
    check(digest(original) == ORIGINAL, "CLIENT_SERVICE_NODE_PREIMAGE")
    for tool, pin in TOOLS.items():
        check(digest(stable(tool)) == pin, "CLIENT_TOOL_PREIMAGE")
    for rel, pin in SDK.items():
        code = stable(sdk / "native" / rel, 2000000)
        check(digest(code) == pin, "CLIENT_SDK_PREIMAGE")
        if rel.endswith(".inc.mm"):
            check(b"nodeImagePath.c_str()] maximum:134217728 image:YES" in code, "CLIENT_LIMIT_SOURCE")
        else:
            check(b"(uint64_t)s.st_size>maximum" in code and b"AUTH_IDENTITY_NATIVE_RELEASE_IDENTITY_INVALID" in code,
                  "CLIENT_LIMIT_CHECK")
    invoke("/usr/bin/codesign", "--verify", "--strict", node)
    return original

def sections(data):
    # Only this arm64 MH_EXECUTE with its pinned Xcode layout is supported.
    # Retain every instruction and immutable or mutable data page, as well as
    # dyld imports, chained fixups and exports. Only local debugging symbols,
    # linkedit offsets, padding and the new development seal may differ.
    magic, cpu, _, kind, count, length, _, _ = struct.unpack_from("<8I", data)
    check(magic == 0xfeedfacf and cpu == 0x100000c and kind == 2 and 0 < count <= 64, "CLIENT_ARCH")
    offset, start, end = 32, 32 + length, None
    records = []
    link = {}
    for _ in range(count):
        cmd, size = struct.unpack_from("<II", data, offset)
        check(size >= 8 and size % 8 == 0 and offset + size <= start, "CLIENT_LAYOUT")
        row = data[offset:offset+size]
        offset += size
        if cmd == 0x19 and row[8:24].rstrip(b"\0") == b"__LINKEDIT":
            check(end is None, "CLIENT_LINKEDIT_COUNT")
            end, length = struct.unpack_from("<QQ", row, 40)
            check(start < end <= len(data) and end + length == len(data), "CLIENT_LINKEDIT")
            records.append(row[:32] + row[40:48] + row[56:])
        elif cmd in {0x80000033, 0x80000034, 0x26, 0x29}:
            where, length = struct.unpack_from("<II", row, 8)
            check(cmd not in link and where + length <= len(data), "CLIENT_LINK_COMMAND")
            link[cmd] = digest(data[where:where+length])
        elif cmd not in {2, 0xb, 0x1d}:  # SYMTAB, DYSYMTAB and CODE_SIGNATURE
            records.append(row)
    check(offset == start and end and len(link) == 4, "CLIENT_DISPATCH")
    return {"header": digest(data[:32]), "loadCommands": digest(b"".join(records)),
            "runtimePages": digest(data[start:end]), "pageBytes": end-start,
            "dyld": {hex(cmd): value for cmd, value in sorted(link.items())}}

def verify(raw, dest):
    data = stable(dest, LIMIT, private=True)
    shape = sections(raw)
    other = sections(data)
    for name in shape:
        check(shape[name] == other[name], "CLIENT_RUNTIME_CHANGED_" + name)
    check(digest(data) == OUTPUT, "CLIENT_NODE_PIN")
    invoke("/usr/bin/codesign", "--verify", "--strict", dest)
    probe = ("process.stdout.write(JSON.stringify([process.platform,process.arch,process.version,"
             "process.versions.openssl,process.execPath]));")
    actual = json.loads(invoke(dest, "--no-global-search-paths", "--no-addons", "--disable-sigusr1", "-e", probe))
    check(actual == ["darwin", "arm64", "v26.7.0", "3.6.4", str(dest)], "CLIENT_RUNTIME_VERSIONS")
    check(stable(dest, LIMIT, private=True) == data, "CLIENT_OUTPUT_CHANGED")
    return {"role": "wallet-client-source-verifier-only", "cap": LIMIT, "input": ORIGINAL,
            "inputBytes": len(raw), "excess": max(0, len(raw) - LIMIT),
            "versions": actual[:-1], "content": shape, "output": digest(data),
            "outputBytes": len(data), "remaining": LIMIT - len(data),
            "developerOnly": True, "admitted": False, "installed": False}

def run(action, node, sdk, out):
    check(os.getuid() == os.geteuid() and os.getuid() > 0 and os.umask(0o077) == 0o077, "CLIENT_OPERATOR")
    check(action in {"make", "verify"} and out.is_absolute() and out.parent.resolve(strict=True) == out.parent, "CLIENT_USAGE")
    osinfo = out.parent.lstat()
    check(stat.S_ISDIR(osinfo.st_mode) and stat.S_IMODE(osinfo.st_mode) == 0o700 and osinfo.st_uid == os.getuid(), "CLIENT_PARENT")
    raw = pin_inputs(node, sdk)
    dest = out / "node"
    report = out / "REVIEW.json"
    if action == "make":
        out.mkdir(mode=0o700)
        invoke(STRIP, "-x", "-o", dest, node)
        os.chmod(dest, 0o500, follow_symlinks=False)
    result = verify(raw, dest)
    check(stable(node, private=True) == raw, "CLIENT_SERVICE_CHANGED")
    serialized = (json.dumps(result, sort_keys=True, separators=(",", ":")) + "\n").encode()
    if action == "make":
        with report.open("xb") as f:
            f.write(serialized)
            f.flush()
            os.fsync(f.fileno())
    check(stable(report, 4096, private=True) == serialized, "CLIENT_RECEIPT_MISMATCH")
    print(json.dumps({k:result[k] for k in ("inputBytes","cap","excess","outputBytes","output","remaining","admitted")}))

if __name__ == "__main__":
    check(len(sys.argv) == 5, "CLIENT_USAGE")
    run(sys.argv[1], *map(Path, sys.argv[2:]))
