"""Build Wallet payment producer objects from the original frozen component inputs.

Usage: python3 scripts/verify-wallet-pay-producer.py FULL_AUTH_REPO NEW_OUTPUT
Run in a checkout including apps/pay/native/{producer,testsupport}. This only
checks compilation and request encoding. It never loads an addon, opens a
Source, dispatches requests, or signs anything.
"""
import hashlib
import json
from pathlib import Path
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


def main(source, dest):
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
    files = []
    for name in ('pay_native_kernel.cpp', 'pay_native_kernel.hpp',
                 'pay_native_source_lease_private.h', 'pay_native_runtime_private.hpp',
                 'pay_native_channel_private.hpp'):
        row = rows[auth + name]
        read_pinned(root / name, row['sha256'], row['bytes'])
        files.append(dict(path=name, bytes=row['bytes'], sha256=row['sha256']))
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


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit('Expected full Auth repository and new output directory')
    main(Path(sys.argv[1]), Path(sys.argv[2]).absolute())
