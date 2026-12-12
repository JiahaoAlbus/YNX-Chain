#!/usr/bin/env python3
"""Exercise the real Nym publication state machine without connecting to a system service."""
from pathlib import Path
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
PRODUCT = HERE.parents[2] / "native/Sources/YNXBrowserNative/NymTorListenerPublication.swift"


def main():
    source = PRODUCT.read_text().replace("import YNXBrowserCore\n", "")
    start = source.index("private final class NymTorPublisherConnection:")
    end = source.index("/// This object's publication ID", start)
    transport = source[start:end]
    assert "setCodeSigningRequirement(RoutedIsolationConfiguration.requirement(" in transport
    assert "options: .privileged" in transport and "xpc.invalidate()" in transport
    source = source[:start] + "// PROBE TRANSPORT\n" + source[end:]
    # The real production entry is separately typechecked with the frozen Browser app.
    source = source[:source.index("@MainActor extension NymProtectedRouteProvider")]
    fixture = (HERE / "NymTorPublicationProbe.swift").read_text()
    source = source.replace("// PROBE TRANSPORT", fixture)
    with tempfile.TemporaryDirectory(prefix="ynx-nym-publication-") as scratch:
        probe = Path(scratch) / "Probe.swift"
        probe.write_text(source)
        exe = Path(scratch) / "probe"
        subprocess.run(["xcrun", "swiftc", "-parse-as-library", "-swift-version", "6",
                        str(probe), "-o", str(exe)], check=True, timeout=45)
        subprocess.run([str(exe)], check=True, timeout=15)


if __name__ == "__main__":
    main()
