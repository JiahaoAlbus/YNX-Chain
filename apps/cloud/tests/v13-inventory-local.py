"""One offline integration run of the selected IDE sample. No Cloud submission."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import time

IMAGE = 'sha256:622f209f6c16ba5af4d9a337cae6577d096f17174b904cfc6a5b0c81a2679c24'
ARTIFACT = 'a05b61ff555c796adb284b69450e8360920418b511e5bb86fded7c1a4b2b18eb'
PROBE = """
const fs = require('node:fs'), crypto = require('node:crypto');
const sha = crypto.createHash('sha256').update(fs.readFileSync('/app/artifact.mjs')).digest('hex');
if (sha !== process.argv[1]) throw Error('Artifact changed');
(async () => {
  for (const [method,path] of [['HEAD','/'],['GET','/'],['GET','/inventory']]) {
    const r = await fetch('http://127.0.0.1:8080'+path, {method,redirect:'error',signal:AbortSignal.timeout(3000)});
    console.log(JSON.stringify({sha,method,path,status:r.status,body:method==='GET'?await r.json():null}));
  }
})()
"""


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def run(artifact, out):
    data = artifact.read_bytes()
    check(len(data) == 1164 and hashlib.sha256(data).hexdigest() == ARTIFACT, 'wrong selection')
    check(out.is_absolute() and out.resolve() == out and ',' not in str(out), 'need canonical output')
    out.mkdir(mode=0o700)
    staged = out / 'artifact.mjs'
    staged.write_bytes(data)
    staged.chmod(0o444)
    socket = Path.home() / '.docker/run/docker.sock'
    check(socket.is_socket(), 'local Docker Desktop socket required')

    def docker(*args):
        return subprocess.run(['/usr/local/bin/docker','--host','unix://' + str(socket),*args],
                              check=True, text=True, stdout=subprocess.PIPE, timeout=30,
                              env={'PATH':'/usr/local/bin:/usr/bin:/bin','HOME':str(out)}).stdout.strip()

    cid = docker('create','--pull=never','--platform=linux/amd64','--restart=no','--read-only',
                 '--user=10001:10001','--cap-drop=ALL','--security-opt=no-new-privileges',
                 '--network=none','--pids-limit=64','--cpus=0.5','--memory=128m','--memory-swap=128m',
                 '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=16m','--log-driver=json-file',
                 '--log-opt=max-size=1m','--log-opt=max-file=1','--env=PORT=8080',
                 '--mount',f'type=bind,src={staged},dst=/app/artifact.mjs,readonly',
                 '--entrypoint=/usr/bin/timeout',IMAGE,'--signal=TERM','--kill-after=5s','90s',
                 '/usr/local/bin/node','/app/artifact.mjs')
    check(re.fullmatch('[0-9a-f]{64}',cid), 'unknown local container ID')
    (out/'container.id').write_text(cid+'\n')

    def state():
        item, = json.loads(docker('inspect',cid))
        check(item['Id']==cid and item['Image']==IMAGE and item['HostConfig']['NetworkMode']=='none'
              and item['HostConfig']['ReadonlyRootfs'] and item['Config']['User']=='10001:10001'
              and not item['HostConfig']['PortBindings'], 'container identity or isolation changed')
        return item['State']['Status']

    check(state()=='created', 'unexpected initial state')
    check(docker('start',cid)==cid,'no start acknowledgement')
    try:
        for _ in range(15):
            if 'inventory-v2 ready' in docker('logs',cid):
                break
            check(state()=='running','sample exited')
            time.sleep(0.3)
        else:
            raise TimeoutError('no ready log')
        before = state()
        responses = [json.loads(line) for line in docker('exec',cid,'/usr/local/bin/node','-e',PROBE,ARTIFACT).splitlines()]
        logs = docker('logs',cid).splitlines()
        after = state()
        result = dict(image=IMAGE,container=cid,artifact=ARTIFACT,before=before,after=after,
                      responses=responses,logs=logs,network='none',cloudSubmitted=False,authorized=False)
        (out/'runtime.json').write_text(json.dumps(result,indent=2)+'\n')
        check(before==after=='running' and [r['status'] for r in responses]==[204,200,200], 'runtime mismatch')
        check(responses[1]['body']=={'version':'inventory-v2','inventory':'/inventory'} and
              responses[2]['body']=={'version':'inventory-v2','catalog':[{'sku':'pencil','available':12},
              {'sku':'notebook','available':5}]} and logs==['inventory-v2 ready','inventory-v2 inventory read'],
              'inventory or logs differ')
        print(json.dumps(result))
    finally:
        if state()=='running':
            docker('stop','--time=8',cid)
        if state()=='exited':
            (out/'exit.json').write_text(docker('inspect','--format','{{json .State}}',cid)+'\n')
            docker('rm',cid)


if __name__=='__main__':
    run(*(Path(p) for p in sys.argv[1:]))
