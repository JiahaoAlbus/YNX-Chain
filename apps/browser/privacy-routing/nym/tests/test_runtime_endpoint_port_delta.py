#!/usr/bin/python3
"""Execute actual Native runtime endpoint/CLI URL validation callees, offline."""
import argparse
import hashlib
import json
from pathlib import Path
import platform
import subprocess
import tempfile
import time
from test_qualification_consumer_delta import block


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--counterexample', action='store_true')
    parser.add_argument('--selection-only', action='store_true')
    parser.add_argument('--release', action='store_true', help='Also validate the component with Swift -O')
    parser.add_argument('--native-source', type=Path)
    parser.add_argument('--core-source', type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    out = Path(tempfile.mkdtemp(prefix='native-endpoint-port.', dir=args.output)).resolve()
    root = Path(__file__).resolve().parents[3]
    source = args.native_source or root / 'native/Sources/YNXBrowserNative/NymProtectedRouteProvider.swift'
    core = args.core_source or root / 'native/Sources/YNXBrowserCore/NymRouteAdapter.swift'
    probe = Path(__file__).with_name('NymRuntimeEndpointPortDeltaChecks.swift')
    selection_probe = Path(__file__).with_name('NymGatewaySelectionDeltaChecks.swift')
    snapshots = {str(p): p.read_bytes() for p in (source, core, probe, selection_probe, Path(__file__))}
    text = snapshots[str(source)].decode()
    for p in (source, probe, selection_probe):
        (out / p.name).write_bytes(snapshots[str(p)])
    numeric = block(text, 'static func numeric(_ host: String)')
    methods = [block(text, 'static var bootstrapEndpoints:'), block(text, 'func runtimeEndpoints(')]
    if 'static func publishedWSSPort(' in text:
        methods.append(block(text, 'static func publishedWSSPort('))
    actual = '''import Foundation
import CryptoKit
import CoreFoundation
import Darwin
// Public DATA shells only. No owner, permission, profile, process or network.
struct NymLatestDirectoryInput { let basic: Data; let described: Data }
enum NymReviewedNetworkPolicy {
    struct Endpoint { let purpose: String; let scheme: String; let host: String; let port: UInt16; let addresses: [String] }
}
''' + block(text, 'enum NymProtectedFailure:') + '\nenum NymNumericBootstrapPlan {\n' + numeric + '\n}\n'
    core_text = snapshots[str(core)].decode()
    for declaration in ('public enum NymRouteAdapterError:', 'public struct NymActiveDirectorySelection:',
                        'public enum NymActiveDirectorySelector'):
        actual += block(core_text, declaration) + '\n'
    if 'public struct NymDirectoryGatewayEndpoint:' in core_text:
        actual += block(snapshots[str(core)].decode(), 'public struct NymDirectoryGatewayEndpoint:') + '\n'
    actual += '\nstruct ActualNativeEndpoints {\n' + '\n'.join(methods) + '\n}\n'
    actual += '\n' + block(text, 'struct NymModeGatewayState {') + '\n'
    (out / 'ActualNativeEndpointCallees.swift').write_text(actual)
    commands = [('compile', ['/usr/bin/xcrun', 'swiftc', '-swift-version', '6', '-j', '1', '-target',
                 platform.machine() + '-apple-macosx14.0', '-module-cache-path', str(out / 'module-cache'),
                 *(['-O'] if args.release else []), '-parse-as-library', str(out / 'ActualNativeEndpointCallees.swift'), str(out / probe.name),
                 str(out / selection_probe.name), '-o', str(out / 'probe')], 90),
                ('delta', [str(out / 'probe')] + (['--counterexample'] if args.counterexample else [])
                    + (['--selection-only'] if args.selection_only else []), 10)]
    processes = []
    failed = False
    for name, command, limit in commands:
        start = time.monotonic()
        process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        timed_out = False
        try:
            stdout, stderr = process.communicate(timeout=limit)
        except subprocess.TimeoutExpired:
            timed_out = True
            process.terminate()
            try: stdout, stderr = process.communicate(timeout=2)
            except subprocess.TimeoutExpired:
                process.kill(); stdout, stderr = process.communicate()
        (out / (name + '.stdout')).write_bytes(stdout)
        (out / (name + '.stderr')).write_bytes(stderr)
        processes.append(dict(name=name, argv=command, pid=process.pid, exit=process.returncode,
                              timeout=timed_out, reaped=process.poll() is not None, seconds=time.monotonic()-start))
        if timed_out or process.returncode:
            failed = True
            break
    drift = [path for path, data in snapshots.items() if Path(path).read_bytes() != data]
    receipt = dict(status='FAIL' if failed or drift else ('BUG_REPRODUCED' if args.counterexample else 'PASS'),
                   sourceSHA256={path:hashlib.sha256(data).hexdigest() for path, data in snapshots.items()},
                   sourceDrift=drift, processes=processes, scope='Actual Native method extraction with public DATA shells only',
                   notRun=['wholeNative/Core', 'active live directory', 'vendor', 'profile', 'GUI', 'network', 'platform admission', 'old-package-rebuild'])
    (out / 'RESULT.json').write_text(json.dumps(receipt, indent=2)+'\n')
    print(json.dumps(dict(output=str(out), **receipt), indent=2))
    return 1 if failed or drift else 0


if __name__ == '__main__':
    raise SystemExit(main())
