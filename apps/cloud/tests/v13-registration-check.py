"""Exercise an uninstalled six-tag daemon against a PUBLIC v3 reference only."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

daemon, root = map(Path, sys.argv[1:])
if os.geteuid() == 0 or daemon.resolve(strict=True) != daemon or root.resolve() != root:
    raise ValueError('unprivileged, physical absolute paths required')
root.mkdir(mode=0o700)
release = root / 'PUBLIC-release'
pin = root / 'PUBLIC-reference'
purposes = {
    'catalog': 'ide-project-authority-v1',
    'project': 'ide-project-authority-v1',
    'control': 'ide-project-control-authority-v1',
    'artifact': 'ide-publication-approval-authority-v1',
    'resource': 'ide-publication-approval-authority-v1',
    'deployment-v2': 'cloud-deployment-execution-authority-v2',
    'deployment-v2-read': 'cloud-deployment-recovery-authority-v2',
    'device-v4': 'product-session-device-source-v4',
}
data = dict(version='YNX-IDE-PUBLICATION-SOURCE/v3', sourceId='PUBLIC-source',
            instanceId='PUBLIC-instance', callerIdentity='PUBLIC-actor',
            principalSPKI='a'*64, catalogBinding='b'*64,
            templates={k: dict(sourceId='PUBLIC-'+k, instanceId='PUBLIC-instance',
                               policy={'signatureContract': {'purpose': v}}, node={})
                       for k, v in purposes.items()})
def write(path, value):
    with path.open('x') as stream:
        os.fchmod(stream.fileno(), 0o600)
        json.dump(value, stream)

write(release, data)
digest = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
write(pin, dict(path=str(release), bytes=release.stat().st_size, sha256=digest(release)))
before = {p: digest(p) for p in (daemon, release, pin)}
proc = subprocess.run([daemon, '-check-ide-registrations', pin], timeout=15, cwd=root,
                      env={'PATH':'/usr/bin:/bin','HOME':str(root),'TMPDIR':str(root)},
                      capture_output=True)
expected = dict(status='UNCONFIRMED', authorityGranted=False, findings=[
    'TLS_QUALIFICATION_MISSING_OR_AMBIGUOUS','TLS_LEASE_MISSING_OR_AMBIGUOUS',
    'V4_RECEIVER_UNAVAILABLE','V5_ROOT_UNAVAILABLE'])
if proc.returncode != 78 or proc.stderr or json.loads(proc.stdout) != expected:
    raise RuntimeError('unexpected release check result')
if set(root.iterdir()) != {release,pin} or any(digest(p) != h for p,h in before.items()):
    raise RuntimeError('unexpected files or changed inputs')
print(json.dumps(dict(binary=before[daemon], publicRelease=before[release], report=json.loads(proc.stdout))))
