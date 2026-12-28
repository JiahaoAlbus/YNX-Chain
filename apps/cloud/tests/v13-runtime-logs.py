"""Exercise the V2 receipt command against the original no-network OCI PUBLIC harness."""
from pathlib import Path
import hashlib
import json
import os
import subprocess
import sys

base, cli, artifact, out = map(Path, sys.argv[1:])
here = Path(__file__).resolve().parents[1]
sha = lambda b: hashlib.sha256(b).hexdigest()

def pinned(path, expected):
    if path.resolve(strict=True) != path or not path.is_file():
        raise ValueError(path)
    data = path.read_bytes()
    if sha(data) != expected:
        raise ValueError(path)
    return data

out.mkdir(mode=0o700)
if not out.is_absolute() or out.resolve()!=out or ',' in str(out):
    raise ValueError(out)
source = out/'source'
client = out/'client'
inventory = out/'inventory.mjs'
inventory.write_bytes(pinned(artifact,'a05b61ff555c796adb284b69450e8360920418b511e5bb86fded7c1a4b2b18eb'))
parent = json.loads(pinned(base/'V13-LINK-SOURCE.json','877b7aaa8112cf480730a5641cfe9fcfbcaaa0513b52856fa6601195bdd8677b'))
files = json.loads(pinned(cli/'FILES.json','05057a7d83a044d0a9725cd972bd7feb97003a17f303471723697b17f1f9f2d6'))
inputs = {}
def stage(path,data):
    path.parent.mkdir(parents=True,exist_ok=True)
    with path.open('xb') as f:
        f.write(data)
    inputs[str(path.relative_to(out))]=sha(data)

for name,digest in parent['files'].items():
    b=pinned(base/name,digest)
    if name=='internal/cloud/ide_deployment_actual_inventory_v2_test.go':
        if sha(b)!='38c6e9930cb29fd45b02e8f30f8851014e18270730a42ead902a8a7f78c1d1d2':
            raise ValueError(name)
        # Keep the original PUBLIC approval digest, container and journal.
        # Drive the same operation through the actual private receipt command.
        # Record real same-instance evidence before exercising the separate
        # protected GET. Still fail the run on any unsuccessful HTTP check.
        start=b'if _, err = e.Logs(ctx, op, 4096); err != nil {'
        if b.count(start)!=1:
            raise ValueError('executor check changed')
        b=b.replace(start,b"""expected:=[]byte(`{"version":"inventory-v2","catalog":[{"sku":"pencil","available":12},{"sku":"notebook","available":5}]}`)
        if !bytes.Equal(raw,expected){t.Fatal("catalog data changed")}
        liveLogs,logErr:=e.Logs(ctx,op,4096)
        if logErr!=nil||!bytes.Contains(liveLogs,[]byte("inventory-v2 ready"))||!bytes.Contains(liveLogs,[]byte("inventory-v2 inventory read")){t.Fatal("missing original instance logs",logErr)}
        t.Logf("isolated executor instance=%s state=%s HEAD=204 GET=200 catalog=%s original_logs=%s",op.DeploymentID,state.State,raw,liveLogs)
        """+start)
        left=b.index(b'for _, suffix := range []string{"", "/logs"}')
        right=b.index(b'readScript :=',left)
        b=b[:left]+(here/'tests/v13-inventory-readback.go.inc').read_bytes()+b[right:]
        old=b'await c.inspectRuntime(s)'
        new=b"""await (async()=>{const {runOriginalCloudDeploymentCommand}=await import('./deployment-command-session.mjs');
        const {createHash}=await import('node:crypto');
        const selection={...s,approvalSHA256:createHash('sha256').update('PUBLIC_APPROVAL').digest('hex')};
        const file=process.argv[6], saved=JSON.stringify({schema:'cloud-original-deployment-receipt/2',endpoint:c.endpoint,state:'UNKNOWN',selection});
        fs.writeFileSync(file,saved,{flag:'wx',mode:0o600});
        let result;
        try { result=await runOriginalCloudDeploymentCommand(sdk,['runtime-logs',file]); }
        catch(e) {
          if(fs.readFileSync(file,'utf8')!==saved)throw Error('receipt changed while unavailable');
          const sourceMissing=e.cause?.status===503&&e.cause.message==='IDE_DEPLOYMENT_FINITE_GET_SOURCE_UNAVAILABLE';
          console.error('runtime-logs unavailable, original UNKNOWN receipt unchanged',e.cause?.status??e.status,
            sourceMissing?'IDE_DEPLOYMENT_FINITE_GET_SOURCE_UNAVAILABLE':'OTHER',e.operationRequestId===s.requestId?'original ID retained':'no ID');
          process.exitCode=1;throw Error('original authenticated resource unavailable');
        }
        if(fs.readFileSync(file,'utf8')!==saved||result.operation.approvalSHA256!==selection.approvalSHA256||
          result.operation.runtimeKind!=='node-http-project'||'usage' in result)throw Error('original receipt drift');
        return result;})()"""
        arg=b'listener.URL, op.DeploymentID, state.RuntimeURL)'
        if b.count(old)!=1 or b.count(arg)!=1:
            raise ValueError('test contract changed')
        b=b.replace(old,new).replace(arg,arg[:-1]+b', filepath.Join(t.TempDir(),"public-receipt"))')
        b=b.replace(b'filepath.Join(t.TempDir(),"public-receipt")',b'filepath.Join(receiptDir,"public-receipt")')
        b=b.replace(b'readCmd :=',b'receiptDir:=t.TempDir();if err:=os.Chmod(receiptDir,0700);err!=nil{t.Fatal(err)}; readCmd :=')
    stage(source/name,b)
for row in files:
    name=row['relative']
    if name=='runtime/node' or name.startswith('node_modules/@ynx-chain/open-protocol/'):
        stage(client/name,pinned(cli/'client'/name,row['sha256']))
(client/'runtime/node').chmod(0o755)
for name in ['sdk/package.json','sdk/index.js','client/deployment-client.mjs','client/deployment-command-session.mjs',
             'client/deployment-observation.mjs','client/deployment-usage-data.mjs','client/deployment-v2-bridge.mjs',
             'client/deployment-v2-client.mjs','client/deployment-workflow.mjs']:
    stage(client/'apps/cloud'/name,(here/name).read_bytes())
fixture=client/'node_modules/@ynx-chain/open-protocol/test/fixtures/deployment-v2-manifest.json'
pinned(fixture,'bfff21c8195e2c1a81d46060caa04e73f756b1cb2a1dc164813aa9c6a6b86ecb')
inputs[inventory.name]=sha(inventory.read_bytes())
(out/'inputs.json').write_text(json.dumps(inputs,sort_keys=True,indent=2))
env={k:os.environ[k] for k in ('HOME','PATH','GOCACHE','PKG_CONFIG_PATH')}
env.update(TMPDIR=str(out),GOTMPDIR=str(out),GOWORK='off',GOPROXY='off',GOENV='off',GOTOOLCHAIN='go1.26.10',CGO_ENABLED='1',
           YNX_P04_CLIENT=str(client),YNX_P04_FIXTURE=str(fixture),YNX_P04_INVENTORY=str(inventory),
           YNX_ACTUAL_OCI_BINARY='/usr/local/bin/docker',YNX_ACTUAL_OCI_SOCKET=str(Path.home()/'.docker/run/docker.sock'),
           YNX_ACTUAL_OCI_IMAGE='sha256:622f209f6c16ba5af4d9a337cae6577d096f17174b904cfc6a5b0c81a2679c24')
tags='cloud_auth_v2,cloud_http_v5,cloud_auth_finite_get,cloud_link_finite_get,securelink_openssl,securelink_reviewed_server_tls,cloud_oci_actual,cloud_oci_recovery,cloud_inventory'
exe=out/'inventory.test'
subprocess.run(['go','test','-c','-mod=readonly','-p','2','-tags',tags,'-o',exe,'./internal/cloud'],cwd=source,env=env,check=True)
test='TestP04ActualOCIInventoryV2'
result=subprocess.run([exe,'-test.v','-test.run','^'+test+'$','-test.timeout','4m'],cwd=source,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
print(result.stdout,flush=True)
for rel,pin in inputs.items():
    pinned(out/rel,pin)
reports=[json.loads(line.split('READBACK ',1)[1]) for line in result.stdout.splitlines() if ' READBACK {' in line]
if len(reports)==1:
    (out/'readback.json').write_text(json.dumps(dict(reports[0],exitCode=result.returncode,
        inputsSHA256=sha((out/'inputs.json').read_bytes()),inputCount=len(inputs)),indent=2))
result.check_returncode()
if '--- PASS: '+test+' (' not in result.stdout:
    raise RuntimeError('OCI test was not executed')
if len(reports)!=1:
    raise RuntimeError('missing readback')
print('PUBLIC only, HEAD /, GET /inventory, running, matching resource logs and unchanged receipt',len(inputs))
