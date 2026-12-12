#!/usr/bin/env python3
"""Compile the Nym handoff methods against a controlled lease and a real local TCP listener."""
import subprocess
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SOURCE = HERE.parents[2] / 'native/Sources/YNXBrowserNative/NymProtectedRouteProvider.swift'


def between(source, start, stop):
    i = source.index(start)
    return source[i:source.index(stop, i)]


def main():
    source = SOURCE.read_text()
    declarations = between(source, 'struct NymTorUpstreamBinding:', "/// The mode app's only vendor")
    methods = between(source, '    func acquireTorUpstream(', '    func status() async')
    phase = between(source, '    private(set) var phase: Phase', '    private(set) var cleanup: Cleanup')
    anchor = 'let socketAtReview ='
    assert source.index(anchor) < source.index('let proofAck = try await') < source.index('await awaitProof(pg,')
    assert source.index('await awaitProof(pg,') < source.index('torListener = (graph.nym, proofAck, socketAtReview)')
    assert 'if let upstream = self.torUpstreamLease { _ = try? upstream.requireCurrent() }' in source
    fixture = (HERE / 'NymTorUpstreamProbe.swift').read_text()
    fixture = fixture.replace('// SOURCE DECLARATIONS', declarations).replace('// SOURCE PROPERTIES', phase).replace('// SOURCE METHODS', methods)
    with tempfile.TemporaryDirectory(prefix='ynx-nym-tor-upstream-') as scratch:
        base = Path(scratch)
        probe = base / 'Probe.swift'
        probe.write_text(fixture)
        subprocess.run(['xcrun', 'swiftc', '-parse-as-library', '-swift-version', '6',
                        str(probe), '-o', str(base / 'probe')], check=True, timeout=45)
        subprocess.run([str(base / 'probe')], check=True, timeout=10)


if __name__ == '__main__':
    main()
