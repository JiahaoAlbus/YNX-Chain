"""Check public runtime observations on an expanded development package only."""
from pathlib import Path
import json
import os
import runpy
import sys

root, inventory = map(Path, sys.argv[1:])
if root.name != 'Payload' or root.parent.name != 'expanded' or os.geteuid() == 0:
    raise ValueError('use an expanded package as an unprivileged user')
m = runpy.run_path(str(Path(__file__).resolve().parents[1]/'scripts/package-v13-macos.py'))
profile = m['REGISTRATION']
observed = m['verify'](root, None, profile=profile)
if observed['installedObservation'] or observed['checked'] != 355:
    raise ValueError('unexpected profile')
try:
    m['verify'](root, None, True, profile)
except ValueError as exc:
    if str(exc) != 'unexpected installation directory':
        raise
else:
    raise AssertionError('expanded package accepted as installed')
read = m['public_runtime_files']
rows = read(root, inventory)
if len(rows) != 111 or rows != read(root, inventory):
    raise AssertionError('unstable public identities')
if rows[0]['path'] != str(root/'bin/node') or not rows[1]['path'].endswith(
        '/tls/native/original-server-tls-source-qualification-runner.mjs'):
    raise AssertionError('runtime role mismatch')
if len({(r['device'], r['inode']) for r in rows}) != len(rows):
    raise AssertionError('repeated physical file')
for row in rows:
    s = Path(row['path']).lstat()
    for field, key in [('device','dev'), ('inode','ino'), ('uid','uid'), ('gid','gid'),
                       ('mode','mode'), ('nlink','nlink'), ('bytes','size')]:
        if row[field] != getattr(s, 'st_'+key):
            raise AssertionError(field)
print(json.dumps(dict(checked=observed['checked'], runtimeFiles=len(rows),
                      expandedOnly=True, installed=False, approved=False)))
