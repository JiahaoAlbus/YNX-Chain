#!/usr/bin/env python3
"""Exercise the exact normal status method while cancellation or lease replacement races a poll."""
from pathlib import Path
import subprocess
import tempfile
import sys

HERE = Path(__file__).resolve().parent
PATH = HERE.parents[2] / "native/Sources/YNXBrowserNative/NymProtectedRouteProvider.swift"

def main():
    source = (Path(sys.argv[1]) if len(sys.argv) > 1 else PATH).read_text()
    start = source.index("    func status() async -> PrivacyRouteStatus")
    method = source[start:source.index("    func stop() async", start)]
    stub = (HERE / "NymStatusContinuityProbe.swift").read_text()
    with tempfile.TemporaryDirectory(prefix="ynx-nym-status-") as temp:
        out = Path(temp)
        (out / "Probe.swift").write_text(stub.replace("// PRODUCTION STATUS", method))
        subprocess.run(["xcrun","swiftc","-swift-version","6","-parse-as-library",
                        str(out / "Probe.swift"), "-o",str(out / "probe")],check=True,timeout=45)
        subprocess.run([str(out / "probe")],check=True,timeout=10)

if __name__ == "__main__":
    main()
