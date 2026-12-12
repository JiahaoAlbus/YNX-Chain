"""Build Wallet payment producer objects from the original frozen component inputs.

Usage: python3 scripts/verify-wallet-pay-producer.py FULL_AUTH_REPO NEW_OUTPUT [--link-matched-archive]
Run in a checkout including apps/pay/native/{producer,testsupport}. This only
checks compilation and request encoding. It never loads an addon, opens a
Source, dispatches requests, or signs anything.
"""
import hashlib
import json
from pathlib import Path
import os
import re
import shlex
import subprocess
import sys


def require(condition, name):
    if not condition:
        raise ValueError("Wallet payment input unavailable or changed: " + str(name))


def read_pinned(file, digest, length=None):
    require(file.resolve(strict=True) == file and file.is_file(), file.name)
    data = file.read_bytes()
    require(length is None or len(data) == length, file.name)
    require(hashlib.sha256(data).hexdigest() == digest, file.name)
    return data


def main(source, dest, link_archive=False):
    scripts = Path(__file__).resolve().parent
    repo = scripts.parents[2]
    manifest = json.loads(read_pinned(
        scripts / 'native49-c6-normal-component.data.json',
        'd7b58737c31bb4493b7534040d754ea1919990ac9a9283e459be4b3395a526d3'))
    rows = {row['path']: row for row in manifest['sourceFiles']}
    require(len(rows) == len(manifest['sourceFiles']), 'duplicate component path')
    pay = 'apps/pay/native/producer/'
    auth = 'packages/wallet-auth/native/'
    own = {name for name in rows if name.startswith(pay)}
    require(len(own) == 6 and own == {str(p.relative_to(repo)) for p in
            (repo / pay).iterdir() if p.suffix in ('.hpp', '.cpp')}, 'producer set')
    for name in own:
        read_pinned(repo / name, rows[name]['sha256'], rows[name]['bytes'])
    root = source.resolve(strict=True) / auth
    support = repo / 'apps/pay/native/testsupport/native-producer-normal.cpp'
    if link_archive:
        read_pinned(support, '95ee2fcb300c060eb93a368bb9e48c1b4141cbb8b2a93271055cd03f14e6572a')
        normal = 'vendor/link/libynx_artifact_release.a'
        row = rows[auth + normal]
        binary = read_pinned(root / normal, row['sha256'], row['bytes'])
    # The combined archive calls back into the actual context and product
    # and root loan owners. Do not supply null implementations for those symbols.
    owners = ('pay_native_actual_context.cpp', 'product_pay_source_loan.cpp',
              'pay_root_transport_loan.cpp') if link_archive else ()
    todo = set(owners) | {'pay_native_kernel.cpp', 'pay_native_runtime_private.hpp',
                          'pay_native_channel_private.hpp', 'pay_native_source_lease.cpp'}
    frozen_paths = set()
    files = []
    while todo:
        name = min(todo)
        todo.remove(name)
        if name in frozen_paths or name == 'private_client_v1.h':
            continue
        require(Path(name).name == name and auth + name in rows, name)
        row = rows[auth + name]
        data = read_pinned(root / name, row['sha256'], row['bytes'])
        files.append(dict(path=name, bytes=row['bytes'], sha256=row['sha256']))
        frozen_paths.add(name)
        todo.update(re.findall(r'^\s*#\s*(?:include|import)\s*"([^"]+)"', data.decode(), re.M))
    link = 'vendor/link/include/private_client_v1.h'
    header = rows[auth + link]
    original = rows[auth + 'private_client_v1.h']
    require(all(header[k] == original[k] for k in ('sha256', 'bytes')), 'LINK pair')
    read_pinned(root / link, header['sha256'], header['bytes'])
    runner = repo / 'apps/pay/native/testsupport/run-native-producer.py'
    read_pinned(runner, '697cc6ac078bc56e797b0e1ad6fd6f75a0270c8297fa269c936fb21e7f1fffa6')
    # Canonicalize the pre-existing parent only (macOS maps /tmp to /private/tmp).
    require(dest.name not in ('', '.', '..'), 'output')
    dest = dest.parent.resolve(strict=True) / dest.name
    dest.mkdir(mode=0o700, exist_ok=False)
    boundary = dest / 'inputs.json'
    boundary.write_text(json.dumps(dict(sourceRoot=str(root), files=files,
        linkHeader=dict(header, path=str(root / link))), indent=2))
    subprocess.run([sys.executable, '-I', str(runner), str(boundary),
                    str(dest / 'objects')], check=True)
    for name in own:
        read_pinned(dest / 'objects/producer' / Path(name).name, rows[name]['sha256'], rows[name]['bytes'])


    if not link_archive:
        return
    # Only the matching single production archive, never the fixture runtime.
    obj = dest / 'objects'
    frozen = obj / 'auth/source'
    library = obj / 'libynx_artifact_release.a'
    library.write_bytes(binary)
    (obj / support.name).write_bytes(read_pinned(support,
        '95ee2fcb300c060eb93a368bb9e48c1b4141cbb8b2a93271055cd03f14e6572a'))
    # Class and permission dependencies live in the original C++/ObjC++
    # cohort. Use archive selection, never force-load a Node or Swift module.
    # All 84 input objects are checked, only referenced owners are extracted.
    archive = obj / 'libowners.a'
    cohort = obj / 'cpp'
    cohort.mkdir()
    owners_dir = source.resolve(strict=True) / 'apps/wallet-desktop/native/single49-network-current/objects'
    objects = []
    require(len(manifest['reusedCPPObjects']) == 84, 'C++ input count')
    for row in manifest['reusedCPPObjects']:
        name = Path(row['path']).name
        require(name.endswith('.o'), name)
        path = owners_dir / name
        with (cohort / name).open('xb') as f:
            f.write(read_pinned(path, row['sha256'], row['bytes']))
        objects.append(str(cohort / name))
    subprocess.run(['/usr/bin/ar', 'rcs', str(archive), *objects], check=True, timeout=60)
    command = ['/usr/bin/clang++', '-std=c++17', '-Wall', '-Wextra', '-Werror',
               '-pthread', '-I' + str(frozen), '-I' + str(obj / 'producer'),
               str(frozen / 'pay_native_kernel.cpp'), str(frozen / 'pay_native_source_lease.cpp')]
    command += [str(frozen / name) for name in owners]
    command += [str(obj / (n+'.cpp.o')) for n in
                ('pay_native_requests', 'pay_native_link_channel', 'pay_native_capture')]
    ssl = subprocess.check_output(['pkg-config', '--libs', 'openssl'], text=True,
        env=dict(os.environ, PKG_CONFIG_PATH='/opt/homebrew/opt/openssl@3/lib/pkgconfig'))
    executable = obj / 'normal-archive-test'
    command += [str(obj / support.name), str(library), str(archive), '-framework', 'Foundation',
                '-framework', 'CoreFoundation',
                '-framework', 'Security', '-framework', 'ServiceManagement',
                '-framework', 'LocalAuthentication', '-lbsm', '-lresolv', *shlex.split(ssl), '-o', str(executable)]
    (obj / 'link-command.json').write_text(json.dumps(command, indent=2))
    subprocess.run(command, check=True, timeout=60)
    symbols = subprocess.check_output(['/usr/bin/nm', '-g', str(executable)], text=True)
    require(symbols.count(' T _ynx_wallet_capture_original_pay_channel_v1\n') == 1 and
            '_ynx_link_private_fixture_' not in symbols, 'production symbols')
    result = json.loads(subprocess.check_output([str(executable)], timeout=15,
                        env={'PATH':'/usr/bin:/bin'}))
    require(result == dict(normalArchiveStrongLink=True, missingSourceRefused=True,
            RootAdmission=False, SourceAdmission=False, actualMainMatched=False, installed=False),
            'missing Source refusal')
    result['archiveSHA256'] = hashlib.sha256(binary).hexdigest()
    (dest / 'result.json').write_text(json.dumps(result, indent=2))
    print(json.dumps(result))


if __name__ == '__main__':
    if len(sys.argv) != 3 and not (len(sys.argv)==4 and sys.argv[3]=='--link-matched-archive'):
        raise SystemExit('Expected full Auth repository and new output directory')
    main(Path(sys.argv[1]), Path(sys.argv[2]).absolute(), len(sys.argv)==4)
