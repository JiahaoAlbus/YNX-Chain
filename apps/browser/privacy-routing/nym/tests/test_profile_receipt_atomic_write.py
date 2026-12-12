#!/usr/bin/env python3
"""A short write under a child-only file-size limit must leave the final profile receipt available for retry."""
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROVIDER = HERE.parents[2] / "native/Sources/YNXBrowserNative/NymProtectedRouteProvider.swift"

def main():
    source = (Path(sys.argv[1]) if len(sys.argv) > 1 else PROVIDER).read_text()
    start = source.index("    static func writeNew(_ bytes: Data, to url: URL)")
    method = source[start:source.index("\n    }\n", start) + len("\n    }")]
    probe = r"""
import Darwin
import Foundation

enum NymProtectedFailure: Error { case unsafeJournal, ownershipConflict }
@main struct Probe {
    // EXACT METHOD
    static func main() throws {
        let root = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true).resolvingSymlinksInPath()
        let final = root.appendingPathComponent("profile-complete.json")
        let bytes = Data(repeating: 65, count: 8192)
        var saved = rlimit()
        guard getrlimit(RLIMIT_FSIZE, &saved) == 0 else { exit(2) }
        var low = saved
        low.rlim_cur = 1024
        _ = signal(SIGXFSZ, SIG_IGN)
        guard setrlimit(RLIMIT_FSIZE, &low) == 0 else { exit(2) }
        var failed = false
        do { try writeNew(bytes, to: final) } catch { failed = true }
        guard setrlimit(RLIMIT_FSIZE, &saved) == 0 else { exit(2) }
        guard failed, !FileManager.default.fileExists(atPath: final.path) else {
            print("FAIL incomplete final receipt survived failed write")
            exit(1)
        }
        guard try FileManager.default.contentsOfDirectory(atPath: root.path).isEmpty else { exit(3) }
        try writeNew(bytes, to: final)
        do { try writeNew(Data([66]), to: final); exit(4) } catch NymProtectedFailure.ownershipConflict {}
        guard try Data(contentsOf: final) == bytes else { exit(5) }
        var info = stat()
        guard lstat(final.path, &info) == 0, info.st_mode & 0o777 == 0o600, info.st_nlink == 1 else { exit(6) }
        print("PASS short-write recovery, no partial final receipt, exact retry and immutable collision")
    }
}
"""
    with tempfile.TemporaryDirectory(prefix="ynx-nym-receipt-atomic-") as scratch:
        directory = Path(scratch)
        src = directory / "Probe.swift"
        src.write_text(probe.replace("    // EXACT METHOD", method))
        work = directory / "receipts"
        work.mkdir(mode=0o700)
        subprocess.run(["xcrun","swiftc","-swift-version","6","-parse-as-library",str(src),"-o",
                        str(directory / "probe")],check=True,timeout=45)
        subprocess.run([str(directory / "probe"),str(work)],check=True,timeout=10)

if __name__ == "__main__":
    main()
