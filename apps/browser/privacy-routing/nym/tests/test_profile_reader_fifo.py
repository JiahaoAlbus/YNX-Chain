#!/usr/bin/python3
"""Actual normal profile reader with inert, preexisting owned file types.

No path replacement, race fixture, real profile, keys, network or authority.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile


def block(source, marker):
    start = source.index(marker); end = source.index('{', start) + 1; depth = 1
    while depth:
        depth += (source[end] == '{') - (source[end] == '}'); end += 1
    return source[start:end]


SWIFT = r'''
import Foundation
import Darwin
enum NymProtectedFailure: Error { case invalidProfileReceipt, unsafeJournal, provisioningUnknown }
enum NymRouteAdapterError: Error { case profileInUse }
PROFILE_TYPES
enum NymModeProfileReceipt {
    struct Plan { let profileID: String; let operation: String }
METHOD
}
typealias Reader = NymModeProfileReceipt
final class ProfileAttempt {
    var profileLease: NymProfileLease?
    func start(root: URL, intent: URL, planned: Reader.Plan, acknowledged: Bool, whileWaiting: () throws -> Void = {}) throws {
        PRE_ACK
        try whileWaiting()
        guard acknowledged else { return }
        AT_RESUME
    }
}
@main struct Main {
    static func main() throws {
        let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        let profileDirectory = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)
        var rows: [String] = []
        let regular = directory.appendingPathComponent("regular")
        try Data("fixture".utf8).write(to: regular, options: .withoutOverwriting)
        precondition(chmod(regular.path, 0o600) == 0)
        let bytes = try Reader.readIfPresent(regular)
        precondition(bytes == Data("fixture".utf8)); rows.append("regular-read")
        let absent = try Reader.readIfPresent(directory.appendingPathComponent("absent"))
        precondition(absent == nil); rows.append("missing-is-nil")
        let fifo = directory.appendingPathComponent("preexisting-fifo")
        precondition(mkfifo(fifo.path, 0o600) == 0)
        do { _ = try Reader.readIfPresent(fifo); fatalError("FIFO accepted") }
        catch NymProtectedFailure.invalidProfileReceipt { rows.append("preexisting-fifo-refused") }
        let link = directory.appendingPathComponent("symlink")
        precondition(symlink(regular.path, link.path) == 0)
        do { _ = try Reader.readIfPresent(link); fatalError("Symlink accepted") }
        catch NymProtectedFailure.invalidProfileReceipt { rows.append("symlink-refused") }
        precondition(chmod(regular.path, 0o644) == 0)
        do { _ = try Reader.readIfPresent(regular); fatalError("Public mode accepted") }
        catch NymProtectedFailure.invalidProfileReceipt { rows.append("wrong-mode-refused") }
        let attempt = ProfileAttempt()
        let planned = Reader.Plan(profileID: "ynx-route-bundled-" + UUID().uuidString.lowercased(), operation: UUID().uuidString)
        let root = profileDirectory.appendingPathComponent(planned.profileID, isDirectory: true)
        let intent = profileDirectory.appendingPathComponent("intent.json")
        try attempt.start(root: root, intent: intent, planned: planned, acknowledged: false)
        guard !FileManager.default.fileExists(atPath: root.path), !FileManager.default.fileExists(atPath: intent.path)
        else { print("Profile or intent created before the auxiliary acknowledgement"); exit(1) }
        rows.append("rejected-before-ack-leaves-no-profile-and-no-intent")
        try attempt.start(root: root, intent: intent, planned: planned, acknowledged: true)
        let original = try Data(contentsOf: intent)
        let record = try JSONDecoder().decode(NymProvisioningIntent.Record.self, from: original)
        precondition(record.state == "UNKNOWN" && record.profileID == planned.profileID)
        precondition(FileManager.default.fileExists(atPath: root.appendingPathComponent("data").path))
        do { _ = try NymProfileLease(url: root.appendingPathComponent(".ynx-run.lock")); fatalError("second lease accepted") }
        catch NymRouteAdapterError.profileInUse { rows.append("explicit-retry-owns-fresh-profile") }
        do { try attempt.start(root: root, intent: intent, planned: planned, acknowledged: true); fatalError("replayed") }
        catch NymProtectedFailure.provisioningUnknown {
            let preserved = try Data(contentsOf: intent)
            precondition(preserved == original); rows.append("unknown-retained")
        }
        let collision = profileDirectory.appendingPathComponent("foreign", isDirectory: true)
        let secondIntent = profileDirectory.appendingPathComponent("second-intent.json")
        do {
            try attempt.start(root: collision, intent: secondIntent, planned: planned, acknowledged: true) {
                try FileManager.default.createDirectory(at: collision, withIntermediateDirectories: false)
            }
            fatalError("adopted existing directory")
        } catch NymProtectedFailure.provisioningUnknown {
            precondition(!FileManager.default.fileExists(atPath: secondIntent.path))
            let items = try FileManager.default.contentsOfDirectory(atPath: collision.path)
            precondition(items.isEmpty); rows.append("foreign-root-during-acquisition-preserved")
        }
        print(String(decoding: try JSONSerialization.data(withJSONObject: rows), as: UTF8.self))
    }
}
'''


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--provider-source', type=Path)
    parser.add_argument('--profile-fixtures-parent', type=Path, help='Canonical parent for a new temporary profile fixture')
    args = parser.parse_args(); out = args.output.absolute(); out.mkdir(mode=0o700, exist_ok=False)
    native_root = Path(__file__).resolve().parents[3] / 'native/Sources'
    native = args.provider_source or native_root / 'YNXBrowserNative/NymProtectedRouteProvider.swift'
    raw = native.read_bytes(); source = raw.decode(); method = block(source, 'static func readIfPresent(')
    assert method.count('O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC') == 1
    assert 'actual.st_dev == info.st_dev' in method and 'actual.st_ino == info.st_ino' in method
    assert 'info.st_mode & S_IFMT == S_IFREG' in method and 'actual.st_nlink == 1' in method
    (out / 'after-method.swift').write_text(method)
    setup = block(source, 'func prepareMode(')
    pre_ack = setup[setup.index('var original = stat()'):setup.index('let args = ["init"')]
    start = setup.index('beforeResume: {', setup.index('let args = ["init"')) + len('beforeResume: {')
    at_resume = setup[start:setup.index('\n                })', start)]
    methods = [method, block(source, 'static func ensurePrivateDirectory(')]
    if 'static func claimFreshInitialization(' in source:
        methods.append(block(source, 'static func claimFreshInitialization('))
    types = [block(source, 'enum NymProvisioningIntent {'),
             block((native_root / 'YNXBrowserCore/NymRouteAdapter.swift').read_text(), 'public final class NymProfileLease:')]
    (out / 'after.swift').write_text(SWIFT.replace('METHOD', '\n'.join(methods)).replace('PROFILE_TYPES', '\n'.join(types))
                                .replace('PRE_ACK', pre_ack).replace('AT_RESUME', at_resume))
    steps = []; failure = None
    try:
        compiler = subprocess.check_output(['/usr/bin/xcrun', '--find', 'swiftc'], text=True, timeout=3).strip()
        sdk = subprocess.check_output(['/usr/bin/xcrun', '--show-sdk-path'], text=True, timeout=3).strip()
        (out / 'tmp').mkdir()
        profile_parent = args.profile_fixtures_parent or out.resolve()
        # Foundation folds /private/tmp and /private/var to symlinked aliases.
        # The production profile contract requires a path without symlink ancestors.
        if args.profile_fixtures_parent is None and profile_parent.is_relative_to('/private'):
            profile_parent = Path.home() / 'Library/Caches'
        with tempfile.TemporaryDirectory(prefix='ynx-reader-', dir='/tmp') as alias, \
             tempfile.TemporaryDirectory(prefix='ynx-profile-fixture-', dir=profile_parent) as profile_directory:
            os.symlink(out / 'tmp', Path(alias) / 'tmp')
            env = dict(os.environ, TMPDIR=str(Path(alias) / 'tmp') + '/')
            directory = out / 'owned-files'; directory.mkdir(mode=0o700)
            commands = [('compile', [compiler, '-swift-version', '6', '-sdk', sdk, '-parse-as-library', '-module-cache-path', str(out / 'cache'), str(out / 'after.swift'), '-o', str(out / 'after')], 20),
                        ('ordinary-reader', [str(out / 'after'), str(directory), profile_directory], 3)]
            for name, argv, limit in commands:
                with (out / (name + '.stdout')).open('xb') as stdout, (out / (name + '.stderr')).open('xb') as stderr:
                    child = subprocess.Popen(argv, env=env, stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr, start_new_session=True)
                    row = dict(name=name, PID=child.pid, PGID=child.pid, argv=argv, timedOut=False); steps.append(row)
                    try:
                        try: child.wait(timeout=limit)
                        except subprocess.TimeoutExpired: row['timedOut'] = True
                    finally:
                        if child.poll() is None and os.getpgid(child.pid) == child.pid: os.killpg(child.pid, signal.SIGKILL)
                        child.wait(timeout=3); row.update(originalWait=child.returncode, reaped=True)
                    assert not row['timedOut'] and child.returncode == 0
        assert native.read_bytes() == raw
    except BaseException as error:
        failure = type(error).__name__ + ':' + str(error); raise
    finally:
        result = dict(schema='P05_NYM_PROFILE_READER_FIFO_DELTA_V1', firstFailure=failure, steps=steps,
            sourceSHA256=hashlib.sha256(raw).hexdigest(), testSHA256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            actualAfterMethodSHA256=hashlib.sha256(method.encode()).hexdigest(),
            openFlags='O_RDONLY|O_NONBLOCK|O_NOFOLLOW|O_CLOEXEC', originalTypeIdentityModeLinkSizeChecksRetained=True,
            network=False, profile=False, qualification=False, remainingOwned=[] if all(s.get('reaped') for s in steps) else 'UNKNOWN')
        (out / 'RESULT.json').write_text(json.dumps(result, indent=2)+'\n')
    print(json.dumps({'passed': True, 'receipt': str(out / 'RESULT.json')}))


if __name__ == '__main__': main()
