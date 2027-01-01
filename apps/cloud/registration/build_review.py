"""Build private decision intake and Auth R4 ledger components separately."""
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys

base, auth, out = map(Path, sys.argv[1:])
here = Path(__file__).resolve().parent
package = Path('internal/developerauthority')
leaf = 'deployment_v2_publisher_install.go'
for path in (base, auth, out):
    if not path.is_absolute() or path != path.resolve():
        raise ValueError(path)
if any(out.is_relative_to(p) for p in (base, auth, here)):
    raise ValueError('separate build directory required')
out.mkdir(mode=0o700)
root = out/'source'
pins = {}

def read(path, expected=None):
    if not path.is_file() or path != path.resolve(strict=True):
        raise ValueError(path)
    data = path.read_bytes()
    if expected and sha256(data).hexdigest() != expected:
        raise ValueError(path)
    return data

def stage(rel, data):
    target = root/rel
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with target.open('xb') as f:
        f.write(data)
    pins[str(rel)] = sha256(data).hexdigest()

parent = '877b7aaa8112cf480730a5641cfe9fcfbcaaa0513b52856fa6601195bdd8677b'
for rel, pin in json.loads(read(base/'V13-LINK-SOURCE.json',parent))['files'].items():
    stage(rel,read(base/rel,pin))
stage(package/leaf, read(auth/package/leaf,'27f5661c0a91f50857c1fbc36a81430e5dc0637c3c71dcbf5623455be8fae677'))
components = {
    'intake': ('ide_review_intake,ide_installer_review', {'review_intake.go','review_files.go','installer_review.go'}),
    'custodian': ('ide_ledger_custodian,ide_publisher_review', {leaf,'publisher_host.go','publisher_review.go'}),
}
managed = {'review_common.go'}
for _, names in components.values():
    managed.update(names)
for name in managed - {leaf}:
    stage(package/name, read(here/name))
for name in ['review.sql','review_intake.sql']:
    stage('schema/'+name, read(here/name))

env = {k:os.environ[k] for k in ('PATH','HOME','GOCACHE','TMPDIR','PKG_CONFIG_PATH')}
env.update(CGO_ENABLED='1',GOPROXY='off',GOWORK='off',GOENV='off',GOTOOLCHAIN='go1.26.10',
           GOTMPDIR=env['TMPDIR'],MACOSX_DEPLOYMENT_TARGET='27.2')
tags = 'cloud_auth_v2,cloud_http_v5,cloud_auth_finite_get,cloud_link_finite_get,securelink_openssl,securelink_reviewed_server_tls'
report = dict(parent=parent,files=pins,outputs={})
for role, (extra, names) in components.items():
    flags = ['-mod=readonly','-tags',tags+','+extra]
    pkg = './'+str(package)
    graph = json.loads(subprocess.check_output(['go','list','-json',*flags,pkg],cwd=root,env=env))
    compiled = set(graph['GoFiles']+graph.get('CgoFiles',[]))
    if compiled & managed != names | {'review_common.go'}:
        raise ValueError('role composition mismatch')
    archive = out/(role+'.a')
    subprocess.run(['go','build','-p','2','-trimpath',*flags,'-o',archive,pkg],cwd=root,env=env,check=True)
    digest = sha256(read(archive)).hexdigest()
    report['outputs'][role] = dict(sha256=digest,tags=flags[-1],inputs=sorted(compiled))
    print(role,digest,flush=True)
for rel, pin in pins.items():
    read(root/rel,pin)
(out/'BUILD.json').write_text(json.dumps(report,indent=2,sort_keys=True)+'\n')
