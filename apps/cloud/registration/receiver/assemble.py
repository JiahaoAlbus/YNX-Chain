"""Pin SDK R5 and R4 for a private receiver build in a fresh V13 copy."""
import hashlib
import json
from pathlib import Path
import os
import subprocess
import sys

base, sdk, out = map(Path,sys.argv[1:])
here=Path(__file__).resolve().parent
def sha(data):
    return hashlib.sha256(data).hexdigest()
def read(path,expected):
    if not path.is_file() or path.resolve(strict=True)!=path:
        raise ValueError(path)
    data=path.read_bytes()
    if sha(data)!=expected:
        raise ValueError(path)
    return data
if not out.is_absolute() or out.resolve()!=out or out.is_relative_to(base) or out.is_relative_to(sdk):
    raise ValueError('new absolute directory required')
out.mkdir(mode=0o700)
source=out/'source'
package=source/'internal/developerauthority'
manifest=json.loads(read(base/'V13-LINK-SOURCE.json','877b7aaa8112cf480730a5641cfe9fcfbcaaa0513b52856fa6601195bdd8677b'))
inputs={}
def write(target,body):
    target.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
    with target.open('xb') as stream:
        stream.write(body)
    inputs[str(target.relative_to(source))]=sha(body)
for name,pin in manifest['files'].items():
    write(source/name,read(base/name,pin))
for path in [here.parent/'review_common.go',here.parent/'review_files.go',here.parent/'installer_review.go',here/'receiver.go',here/'installer_host.go',here/'installer_operator.go',here/'peer_darwin.go',here/'peer_identity_darwin.go',here/'reservation_result.go',here/'reservation_reader.go',here/'reservation_wire.go',here/'bridge.cc',here/'bridge.h']:
    write(package/path.name,path.read_bytes())
write(package/'installer_fence_store.go',read(sdk/'r5-store/installer_fence_store.go','011c529711a1def636d8b45a5b6ed5ee5b3205f33479d716daad6fa9efc0b114'))
for name,pin in {
 'r3/registration.hpp':'1a79be1b4d34aac0752cca3ecdc0152b14d1e988e4861947f0c42b284fe7299b',
 'r3/protected-host.hpp':'5b8dfa3bf8cde220fc98f3d19b03926d40a7cf4db00996d78cac2b094d584fb6',
 'r3/decision.hpp':'02c479bddebfae580560d93963d074ac087ed1df095cf4e1b22e390fbf15b227',
 'r4-directory/reviewed-directory.hpp':'0d33542d73a1cf842611f2caee5dd33b43edaef5b7581dfadb656fde13505b1b',
 'r4-directory/build.ucHwe28p/libynx-e11-directory.a':'116d14a30ad715e0be3a184b86333f2186f3c264f82028e3354e48692997e3a6',
 'r5-fence/fence.hpp':'20bb726e6ebc85fa03be6710f5b56dcf6df5ddd5d25200c6a5ffb2abb7e615bd',
 'r5-fence/original-data.hpp':'f0c8e18d7524865ff5f829e208547041c0ce1cb98d4246d4d64d3562c802ecf9',
 'r5-fence/build.Hg1spJOj/libynx-e11-fenced.a':'e2fbad3d012c4c6f487ad6bb6099909543d4e6b9897c371bdfc9e371d97714a7',
}.items():
    write(package/(Path(name).name if name.endswith('.a') else name),read(sdk/name,pin))
(out/'inputs.json').write_text(json.dumps(inputs,indent=2))
env={k:os.environ[k] for k in ('PATH','HOME','GOCACHE','TMPDIR','PKG_CONFIG_PATH')}
env.update(CGO_ENABLED='1',GOPROXY='off',GOWORK='off',GOENV='off',GOTOOLCHAIN='go1.26.10',GOTMPDIR=env['TMPDIR'],MACOSX_DEPLOYMENT_TARGET='27.2')
tags='cloud_auth_v2,cloud_http_v5,cloud_auth_finite_get,cloud_link_finite_get,securelink_openssl,securelink_reviewed_server_tls,ide_installer_review,ide_installer_receiver'
def go(*args):
    subprocess.run(['go',*args],check=True,cwd=source,env=env)
go('build','-p','2','-mod=readonly','-trimpath','-tags',tags,'-o',out/'receiver.a','./internal/developerauthority')
reader_tags=tags.split(',ide_installer_review')[0]+',ide_reservation_reader'
listed=json.loads(subprocess.check_output(['go','list','-mod=readonly','-json','-tags',reader_tags,'./internal/developerauthority'],cwd=source,env=env))
selected=set(listed.get('GoFiles',[])+listed.get('CgoFiles',[])+listed.get('CXXFiles',[]))
if selected.intersection({'receiver.go','installer_host.go','installer_operator.go','bridge.cc','reservation_wire.go','installer_review.go','review_files.go','installer_fence_store.go','peer_darwin.go'}) or not {'reservation_reader.go','peer_identity_darwin.go','reservation_result.go'} <= selected:
    raise ValueError('unexpected read-only assembly')
go('build','-p','2','-mod=readonly','-trimpath','-tags',reader_tags,'-o',out/'reader.a','./internal/developerauthority')
print('reader archive',sha((out/'reader.a').read_bytes()),flush=True)
for name,pin in inputs.items():
    read(source/name,pin)
print('private archive',sha((out/'receiver.a').read_bytes()),flush=True)
