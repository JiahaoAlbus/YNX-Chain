"""Offline Node to Go readback, using the original isolated receiver assembly."""
import hashlib, json, os, subprocess, sys
from pathlib import Path
go, node, out = map(Path,sys.argv[1:])
here = Path(__file__).resolve().parent
src = go/'source'
pkg = src/'internal/developerauthority'
if os.geteuid()==0 or not all(p.resolve()==p for p in (go,node,out)):
    raise ValueError('unprivileged and canonical paths required')
def verify(path,digest):
    if path.resolve()!=path or hashlib.sha256(path.read_bytes()).hexdigest()!=digest:
        raise ValueError(path)
def check():
    verify(go/'inputs.json','156d491424af03c32a34e7ab69eaf0bc4ebde5eb9025991e8a3cf109770bc5a6')
    verify(node/'BUILD.json','df819cfb9a8bac2b823d641932b55410b3ae8d1a3b1036977867f498058053d5')
    for name,h in json.loads((go/'inputs.json').read_text()).items():
        verify(src/name,h)
    for name,h in json.loads((node/'BUILD.json').read_text())['files'].items():
        verify(node/name,h)
        if name in ('operator.mjs','wire.mjs','peer.c'):
            verify(here/name,h)
    shared = here.parent.parent/'review_files.go'
    verify(pkg/shared.name,hashlib.sha256(shared.read_bytes()).hexdigest())
    for file in here.parent.glob('*.go'):
        if not file.name.endswith('_test.go'):
            verify(pkg/file.name,hashlib.sha256(file.read_bytes()).hexdigest())
check()
overlay=out/'wire.json'
with overlay.open('x') as f:
    json.dump({'Replace':{str(pkg/name):str(here/name) for name in ('go_peer_test.go','installer_host_test.go')}},f)
tags='cloud_auth_v2,cloud_http_v5,cloud_auth_finite_get,cloud_link_finite_get,securelink_openssl,securelink_reviewed_server_tls,ide_installer_review,ide_installer_receiver'
result=subprocess.run(['go','test','-count=1','-race','-p','2','-mod=readonly','-overlay',overlay,'-tags',tags,'-v','-run','^(TestNodeOriginalRead|TestInstallerHostLease|TestOperatorStreamIsNotReader|TestOperatorIntake)$','./internal/developerauthority'],cwd=src,env={**os.environ,'E11_PUBLIC_FILE_ROOT':str(out),'E11_TEST_BUILD':str(node),'E11_TEST_SCRIPT':str(here/'go-peer.mjs')},stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
print(result.stdout,flush=True)
check()
result.check_returncode()
for case in ['unknown','withdraw','wrong-id','wrong-review','operator','host-recovery']:
    if result.stdout.count('--- PASS: TestNodeOriginalRead/'+case+' (')!=1:
        raise RuntimeError('missing or repeated original read case '+case)

for case in ['parallel', 'generation', 'record', 'read-on-initial', 'shared-pool', 'cancel',
             'missing-decisions', 'no-peer', 'read-peer', 'changed-process', 'operator-on-read']:
    if result.stdout.count('--- PASS: TestInstallerHostLease/'+case+' (') != 1:
        raise RuntimeError('missing or repeated installer case '+case)
if result.stdout.count('--- PASS: TestOperatorStreamIsNotReader (') != 1:
    raise RuntimeError('missing operator channel isolation check')

for case in ['initial', 'observe', 'read-spend', 'wrong-channel', 'wrong-entry', 'changed-review',
             'changed-fence', 'changed-operation', 'wrong-slot', 'cleanup', 'no-deadline', 'concurrent']:
    if result.stdout.count('--- PASS: TestOperatorIntake/'+case+' (') != 1:
        raise RuntimeError('missing or repeated operator intake case '+case)
