"""Materialize only a Wallet Core Go input set. Never dispatch a build, signer or app."""
from hashlib import sha256, sha1
from pathlib import Path
import json
import os
import re
import subprocess
import sys

BASE = '760a30fcb2d5f3a74a2b2b924f584b437b900009'
CREATOR = 'ecdf8073e9f2b03bbb8e8b8d6e9d1bf28673b6a3'
PUBLISHER = '928f49a2ad6bc7d087110a550317712ccf7e651d'
HTTP = '8d134c93d3f5500aea01cd0f0f5e88127d4dd37f'
CAB = 'cmd/ynx-artifact-release-cabi/'
BATCH = 'internal/ynxbatch/'
MODULES = ('go.mod', 'go.sum', 'third_party/cometbft/go.mod', 'third_party/cometbft/go.sum')
DIRS = (CAB, BATCH, 'internal/accountaddress/', 'internal/ynxauth/', 'internal/chain/', 'internal/ethnative/')
# initial_core_test.go imports this pinned in-tree Comet package closure.
COMET = tuple('third_party/cometbft/'+x+'/' for x in (
    'abci/types',
    'crypto',
    'crypto/batch',
    'crypto/ed25519',
    'crypto/encoding',
    'crypto/merkle',
    'crypto/secp256k1',
    'crypto/sr25519',
    'crypto/tmhash',
    'crypto/ynxpq',
    'libs/bits',
    'libs/bytes',
    'libs/json',
    'libs/log',
    'libs/math',
    'libs/os',
    'libs/protoio',
    'libs/pubsub',
    'libs/pubsub/query',
    'libs/pubsub/query/syntax',
    'libs/rand',
    'libs/service',
    'libs/sync',
    'proto/tendermint/crypto',
    'proto/tendermint/libs/bits',
    'proto/tendermint/types',
    'proto/tendermint/version',
    'types',
    'types/time',
    'version',
))
PUBLIC = 'wallet_image_public_test.go'
OLD_API = {
    'YNXAccountInitialSignV1','YNXArtifactPublicationSignV1','YNXDeploymentManifestSignV2',
    'YNXProductSessionDeviceChallengeSignV4','YNXProductSessionDeviceKeypairGenerateV4',
    'YNXProductSessionDeviceRegistrationSignV4','YNXProductSessionHTTPProofSignV4',
    'YNXProductSessionHTTPProofSignV5','YNXProjectControlSignV1','YNXPublisherCustodianSignV1',
    'YNXPublisherGenerateV1','YNXPublisherPoPSignV1','YNXRegisteredANDMemberVerifyN1V1',
    'YNXTransactionBatchSignV1'
}
TX_API = {'YNXTransactionBatchSignOnceV2', 'YNXTransactionBatchReadOriginalV2'}
API = OLD_API | TX_API | {'YNXAuthSourceStatementVerifyV2'}
EXTRA = {
    'YNXProductSessionDeviceKeypairGenerateV4': CREATOR,
    'YNXDeploymentManifestSignV2': PUBLISHER,
    'YNXProductSessionHTTPProofSignV5': HTTP
}
HERE = Path(__file__).resolve().parent

def require(condition, code):
    if not condition:
        raise ValueError(code)

def digest(data):
    return sha256(data).hexdigest()

def canonical(data):
    return (json.dumps(data, sort_keys=True, separators=(',', ':'))+'\n').encode()

def names(prefix, header):
    return [CAB+header+'.h'] + [CAB+prefix+x for x in ('_core.go','_bridge.go','_core_test.go')]

def fixtures(prefix, fixture):
    return [BATCH+prefix+'.go', BATCH+prefix+'_test.go', BATCH+'testdata/'+fixture]

ADDED = {
    CREATOR: names('product_device_keypair_v4','product_device_keypair_v4'),
    PUBLISHER: names('deployment_manifest_v2','deployment_manifest_v2')+
        fixtures('deployment_manifest_v2','deployment_v2_sdk_a7.json'),
    HTTP: names('device_http_v5','product_session_http_v5')+
        fixtures('product_session_http_v5','product-session-proof-v5-public.json')
}

def git(repo, *args, data=None):
    env = dict(PATH='/usr/bin:/bin', HOME='/var/empty', LC_ALL='C', GIT_NO_LAZY_FETCH='1',
               GIT_OPTIONAL_LOCKS='0', GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL='/dev/null')
    return subprocess.check_output(['/usr/bin/git','--no-replace-objects','-C',str(repo),*args],
                                   input=data,env=env,timeout=60)

def entries(repo, commit, paths):
    rows = {}
    raw = git(repo,'ls-tree','-rz',commit,'--',*paths)
    for item in raw.split(b'\0')[:-1]:
        meta, name = item.decode('ascii').split('\t')
        if commit == BASE and name not in MODULES:
            if name.rsplit('/',1)[0]+'/' not in DIRS+COMET or not name.endswith(('.go','.h')):
                continue
            if name.startswith('third_party/') and name.endswith('_test.go'):
                continue
        mode,kind,oid = meta.split()
        require(mode=='100644' and kind=='blob' and not name.startswith('/') and
                '..' not in name and name not in rows, 'CORE_INVALID_ENTRY')
        rows[name] = (commit,oid)
    return rows

def snapshot(repo):
    rows=entries(repo,BASE, MODULES+DIRS+('third_party/cometbft/',))
    require(all(x in rows for x in MODULES), 'CORE_MODULES')
    for commit, paths in ADDED.items():
        add=entries(repo,commit,paths)
        require(set(add)==set(paths) and not (set(rows)&set(paths)), 'CORE_ADDITIONS_ONLY')
        # Every selected file still has exactly the same Git blob in the last supplier tree.
        require({k:v[1] for k,v in add.items()}==
                {k:v[1] for k,v in entries(repo,HTTP,paths).items()}, 'CORE_SUPPLIER_DRIFT')
        rows.update(add)
    batch=git(repo,'cat-file','--batch', data=b''.join((v[1]+'\n').encode() for v in rows.values()))
    out={}
    pos=0
    for name, (commit,oid) in rows.items():
        line=batch.index(b'\n',pos)
        obj,kind,length=batch[pos:line].decode().split()
        pos=line+1
        b=batch[pos:pos+int(length)]
        pos+=len(b)+1
        require(kind=='blob' and obj==oid and len(b)==int(length) and
                sha1(b'blob '+length.encode()+b'\0'+b).hexdigest()==oid, 'CORE_OBJECT')
        out[name]=b
    require(pos==len(batch), 'CORE_BATCH_TRAILER')
    out[CAB+PUBLIC]=(HERE/(PUBLIC+'.txt')).read_bytes()
    exports={}
    for name,data in out.items():
        if not name.startswith(CAB) or not name.endswith('.go') or name.endswith('_test.go'):continue
        for api in re.findall(rb'^//export (\w+)$',data,re.M):
            k=api.decode()
            require(k not in exports, 'CORE_DUPLICATE_EXPORT')
            exports[k]=rows[name][0]
    require(set(exports)==API and all(exports[k]==EXTRA.get(k,BASE) for k in API), 'CORE_EXPORTS')
    graph={k:dict(commit=rows[k][0] if k in rows else None,blob=rows[k][1] if k in rows else None,
                  bytes=len(v),sha256=digest(v)) for k,v in sorted(out.items())}
    report=dict(version=1,base=BASE,added=ADDED,files=graph,exports=exports,
                archiveBuilt=False,signingVerified=False,admission=False)
    return out,canonical(report)

def check(path, data):
    require(path.is_file() and path.resolve(strict=True)==path and path.stat().st_nlink==1 and
            path.read_bytes()==data, 'CORE_DIFFERS:'+path.name)

def verify(out, data, report):
    require(out.is_absolute() and out.resolve(strict=True)==out, 'CORE_NONCANONICAL')
    contents={**data, 'SOURCE.json':report}
    dirs={p for name in contents for p in (out/name).parents if out in p.parents}
    actual=set(out.rglob('*'))
    require(actual=={out/name for name in contents}|dirs and all(not p.is_symlink() for p in actual),
            'CORE_UNTRACKED_OR_MISSING')
    for name,b in contents.items():
        check(out/name,b)

def process(mode, repo, out):
    require(mode in ('prepare','verify'),'CORE_MODE')
    data,report=snapshot(repo)
    require(digest(report)==(HERE/'core.sha256').read_text().strip(), 'CORE_GRAPH_PIN')
    if mode=='prepare':
        require(out.is_absolute() and out.parent.resolve(strict=True)==out.parent and
                Path('/private/tmp') in out.parent.parents and out.parent.stat().st_uid==os.geteuid() and
                out.parent.stat().st_mode & 0o077==0 and out.name=='core', 'CORE_NEW_WORKSPACE')
        out.mkdir(mode=0o700)
        for name,b in {**data,'SOURCE.json':report}.items():
            p=out/name
            p.parent.mkdir(exist_ok=True,parents=True)
            with p.open('xb') as f: f.write(b)
    verify(out,data,report)
    return dict(sourceSHA256=digest(report),inputFiles=len(data),additionalOriginals=18,
                exports=sorted(API),built=False,authorized=False)

if __name__=='__main__':
    os.umask(0o077)
    if len(sys.argv)!=4:sys.exit('core.py prepare|verify /absolute/YNX-Chain /private/tmp/NEW-DIR/core')
    print(json.dumps(process(sys.argv[1],Path(sys.argv[2]),Path(sys.argv[3])),sort_keys=True))
