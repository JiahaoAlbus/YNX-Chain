"""Materialize only a committed SDK prefix for offline image commissioning.
No release row, signature, account, trust anchor or mutable working files.
Keep the exported prefix local. Use a fresh owner-only directory on APFS.
"""
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path


def check(value, why):
    if not value:
        raise ValueError(why)


def export(repo, commit, dest):
    check(re.fullmatch('[0-9a-f]{40}', commit), 'full source commit required')
    repo = repo.resolve(strict=True)
    dest = dest.parent.resolve(strict=True) / dest.name
    git = ['git', '--no-replace-objects', '-C', str(repo)]
    tree = subprocess.check_output(git + ['rev-parse', '--verify', commit+'^{tree}']).decode().strip()
    raw = subprocess.check_output(git + ['ls-tree', '-rz', commit+':packages/wallet-auth'])
    entries = []
    for row in raw.split(b'\0')[:-1]:
        meta, name = row.split(b'\t', 1)
        mode, kind, oid = meta.split()
        name = name.decode('ascii')
        check(mode in (b'100644', b'100755') and kind == b'blob' and
              re.fullmatch(r'[ -~]+', name) and '\\' not in name and
              not set(name.split('/')).intersection(('', '.', '..')), 'invalid SDK entry')
        entries.append((name, oid))
    check(0 < len(entries) <= 30000, 'SDK file count')
    dest.mkdir(mode=0o700)
    prefix = dest / 'packages/wallet-auth'
    prefix.mkdir(parents=True)
    files = []
    total = 0
    with subprocess.Popen(git+['cat-file', '--batch'], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
        try:
            for name, oid in sorted(entries):
                proc.stdin.write(oid+b'\n')
                proc.stdin.flush()
                actual, kind, size = proc.stdout.readline().split()
                total += int(size)
                check(actual == oid and kind == b'blob' and total <= 256*1024*1024, 'blob header')
                data = proc.stdout.read(int(size))
                check(len(data) == int(size) and proc.stdout.read(1) == b'\n' and
                      hashlib.sha1(b'blob '+size+b'\0'+data).hexdigest().encode() == oid, 'blob verification')
                path = prefix / name
                path.parent.mkdir(parents=True, exist_ok=True)
                with path.open('xb') as out:
                    out.write(data)
                files.append(dict(path=name, bytes=len(data), sha256=hashlib.sha256(data).hexdigest()))
        finally:
            proc.stdin.close()
    check(proc.returncode == 0, 'git cat-file failed')
    pins = {r['path']: r['sha256'] for r in files}
    check(pins.get('src/original-auth-runtime-image-source-v1.js') ==
          '215bb8b1f3a22e30d80144a6dbd2af6c9c996f6c87c0c19e3fb07c3e39cdff17' and
          pins.get('src/original-auth-runtime-image-files-v1.js') ==
          'a4548297865d4fd1cba55717993f52cd1e97a621063d519163a4b31a11bc481b', 'commissioning source pins')
    for row in files:
        path = prefix / row['path']
        check(path.resolve(strict=True) == path and path.stat().st_nlink == 1 and
              hashlib.sha256(path.read_bytes()).hexdigest() == row['sha256'], 'prefix changed')
    inventory = dict(schema='ynx-complete-normal-sdk-prefix/v1', prefix=str(prefix),
                     sourceCommit=commit, sourceTree=tree, files=files)
    data = json.dumps(inventory, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()
    check(len(data) <= 16*1024*1024, 'prefix inventory capacity')
    with (dest/'prefix.json').open('xb') as out:
        out.write(data)
    print(commit, tree, len(files), total, hashlib.sha256(data).hexdigest())


if __name__ == '__main__':
    if len(sys.argv) != 4:
        raise SystemExit('expected repository, full commit and fresh private output')
    os.umask(0o077)
    export(Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3]))
