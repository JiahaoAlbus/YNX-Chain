"""Stage the pinned V13 macOS arm64 development daemon with private sibling TLS libraries."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

DAEMON = '2af718bdea6dce97f1a9423db0af7b708e56a91a9ec4bc77e35a9d2aca7c95c8'
REGISTRATION_PAIR = 'c1761a00b4f676453fb89b08f92b500d38a757d228cfae0f28a1ea0370aa7628'
TLS_PAIR = '527e81a1dbcb96e7c595524d86d84dbadfc350064c7a5224d4019214cc61c777'
OBSERVATION = 'b77e4961d183688429a03742adb0cd11dd50cc4de805f52b9188a0a6ee1868a4'
REVIEW = '1d2c3d31e2f426658af56a12c23ae3d207475f44adcf12508aad0abcdd33c917'
LIBS = ('libcrypto.3.dylib', 'libssl.3.dylib')
NESTED = 'Contents/Resources/code/apps/developer/apps/wallet-desktop/native/original-auth-runtime-libs/'
ENV = {'PATH': '/usr/bin:/bin', 'LC_ALL': 'C'}


def check(ok, message):
    if not ok:
        raise ValueError(message)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def original(path, digest):
    check(path.resolve(strict=True) == path and path.is_file(), path)
    data = path.read_bytes()
    check(sha(data) == digest, path)
    return data


def run(*args):
    return subprocess.run(args, env=ENV, check=True, text=True, stdout=subprocess.PIPE).stdout


def stage(binary, observation_dir, review_file, out):
    check(sys.platform == 'darwin' and os.uname().machine == 'arm64', 'macOS arm64 required')
    check(out.resolve() == out, 'absolute canonical destination required')
    observation = json.loads(original(observation_dir / 'DEVELOPMENT_OBSERVATION.json', OBSERVATION))
    review = json.loads(original(review_file, REVIEW))
    check(review['status'] == 'DEVELOPMENT_PHYSICAL_CHECK_PASSED_UNAPPROVED'
          and not review['approved'] and not review['registered']
          and review['inputs'][0]['sha256'] == OBSERVATION, 'wrong independent development check')
    for key, value in review['binding'].items():
        check(observation[key] == value, key)
    check(len(observation['files']) == len(review['observations']) == 11, 'incomplete batch')
    for row in observation['files']:
        path = row['relativePath']
        witness, = [w for w in review['observations'] if w['relativePath'] == path]
        check(witness['after'] == {k: row[k] for k in ('bytes', 'sha256')}, path)
        original(observation_dir / 'after' / path, row['sha256'])
    pair = None
    daemon_pin = DAEMON
    if binary.is_dir():
        manifest = binary / 'BUILD.json'
        pair_pin = sha(manifest.read_bytes())
        check(pair_pin in (TLS_PAIR, REGISTRATION_PAIR), 'unrecognized pair')
        pair = json.loads(original(manifest, pair_pin))
        daemon_pin = pair['products']['ynx-cloudd']
        review_bytes = original(binary / 'bin/ynx-ide-tls-review', pair['products']['ynx-ide-tls-review'])
        binary = binary / 'bin/ynx-cloudd'
    daemon_bytes = original(binary, daemon_pin)
    out.mkdir(mode=0o700)
    lib = out / 'lib'
    lib.mkdir(mode=0o700)
    files = {}
    for name in (*LIBS, 'OPENSSL-AUTHORS.md', 'OPENSSL-LICENSE.txt'):
        path = NESTED + name
        row, = [r for r in observation['files'] if r['relativePath'] == path]
        data = original(observation_dir / 'after' / path, row['sha256'])
        dest = lib / name
        dest.write_bytes(data)
        original(dest, row['sha256'])
        if name in LIBS:
            run('/usr/bin/codesign', '--verify', '--strict', dest)
        files['lib/' + name] = row['sha256']
    daemon = out / 'ynx-cloudd'
    daemon.write_bytes(daemon_bytes)
    daemon.chmod(0o700)
    args = []
    for name in LIBS:
        args.extend(['-change', '/opt/homebrew/opt/openssl@3/lib/' + name, '@loader_path/lib/' + name])
    run('/usr/bin/install_name_tool', *args, daemon)
    run('/usr/bin/codesign', '--force', '--sign', '-', '--timestamp=none', daemon)
    run('/usr/bin/codesign', '--verify', '--strict', daemon)
    deps = run('/usr/bin/otool', '-L', daemon).splitlines()[1:]
    actual = [s.strip().split(' (compatibility')[0] for s in deps]
    non_system = [p for p in actual if not p.startswith(('/usr/lib/', '/System/Library/'))]
    check(sorted(non_system) == sorted('@loader_path/lib/' + x for x in LIBS), non_system)
    files[daemon.name] = sha(daemon.read_bytes())
    # -help exits in Go flag parsing, before any state, authority or listener opens.
    probe = subprocess.run([daemon, '-help'], cwd=out, text=True, capture_output=True, timeout=30,
                           env={**ENV, 'DYLD_PRINT_LIBRARIES': '1'})
    check(probe.returncode == 0 and '-require-ide-deployment' in probe.stderr, 'CLI did not load')
    loaded = [line for line in probe.stderr.splitlines() if line.startswith('dyld[')]
    for name in LIBS:
        found = [line for line in loaded if line.endswith('/' + name)]
        check(len(found) == 1 and found[0].endswith(str(lib / name)), ('library mismatch', name, found))
    if pair:
        checker = out / 'ynx-ide-tls-review'
        checker.write_bytes(review_bytes)
        checker.chmod(0o700)
        run('/usr/bin/codesign', '--verify', '--strict', checker)
        imports = run('/usr/bin/otool', '-L', checker).splitlines()[1:]
        check(all(line.strip().startswith(('/usr/lib/', '/System/Library/')) for line in imports), 'unexpected checker dependency')
        files[checker.name] = pair['products'][checker.name]
    for name, digest in files.items():
        original(out / name, digest)
    minima = {}
    for name in files:
        if name in (daemon.name, 'ynx-ide-tls-review') or name.endswith('.dylib'):
            metadata = run('/usr/bin/xcrun', 'vtool', '-show-build', out / name)
            values = [line.split()[1] for line in metadata.splitlines() if line.strip().startswith('minos ')]
            check(len(values) == 1, ('unexpected slice count', name))
            minima[name] = values[0]
    minimum = max(minima.values(), key=lambda v: tuple(map(int, v.split('.'))))
    report = dict(inputDaemon=daemon_pin, packagedObservation=OBSERVATION, files=files,
                  developmentReview=REVIEW, approved=False,
                  mode='development-ad-hoc', loaded=list(LIBS), minimumMacOS=minimum, componentMinima=minima,
                  serviceStarted=False, registered=False, deployed=False)
    if pair:
        report.update(tlsPair=pair_pin, tlsSource=pair['link'])
    (out / 'BUILD.json').write_text(json.dumps(report, indent=2) + '\n')
    print(json.dumps(report))


if __name__ == '__main__':
    stage(*(Path(arg) for arg in sys.argv[1:]))
