from pathlib import Path
from hashlib import sha256
import json, os, selectors, subprocess, sys
dest = Path(__file__).resolve().parent
service = Path(sys.argv[1]).resolve()
fixture = service / 'test/e2e/committed-navigation.spec.mjs'
sources = [*sorted(p for p in (service/'src').rglob('*') if p.is_file()), fixture]
def pins():
    return {str(p): sha256(p.read_bytes()).hexdigest() for p in sources}
before = pins()
text = fixture.read_text()
seed = text[text.index("const {server,store}=await import"):text.index("    server.listen(")].replace("${count}", "25")
program = seed + """
const {appendFileSync}=await import('node:fs');
server.on('request',req=>appendFileSync(process.env.YNX_REQUEST_LOG,JSON.stringify({method:req.method,path:req.url})+'\\n'));
server.listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+server.address().port+'/'));
process.on('SIGTERM',()=>{server.closeAllConnections();server.close(async()=>{await store.queue;process.exit(0)});});
"""
(dest/'seed-and-serve.mjs.txt').write_text(program)
request_log=dest/'requests.jsonl'
env={'PATH':os.environ['PATH'],'HOME':str(dest),'TMPDIR':str(dest),'YNX_SEARCH_DATA_PATH':str(dest/'owned-index.json'),'YNX_REQUEST_LOG':str(request_log),'YNX_SEARCH_STRUCTURED_LOGS':'off'}
with (dest/'service.stderr').open('w') as errors:
    node = subprocess.Popen(['node','--input-type=module','-e',program], cwd=service, stdout=subprocess.PIPE, stderr=errors, env=env, text=True)
    try:
        with selectors.DefaultSelector() as selector:
            selector.register(node.stdout, selectors.EVENT_READ)
            if not selector.select(timeout=12): raise RuntimeError('Search service startup deadline')
            origin = node.stdout.readline().strip()
        if not origin.startswith('http://127.0.0.1:'): raise RuntimeError('Search service did not start')
        with (dest/'webkit.stdout').open('w') as log,(dest/'webkit.stderr').open('w') as err:
            probe = subprocess.run([str(dest/'SearchWindowCheck'), origin], stdout=log, stderr=err, timeout=110)
    finally:
        node.terminate()
        try: node.wait(timeout=5)
        except subprocess.TimeoutExpired:
            node.kill()
            node.wait()
from urllib.parse import urlsplit, parse_qs
requests = [json.loads(line) for line in request_log.read_text().splitlines()]
queries = [parse_qs(urlsplit(r['path']).query) for r in requests if urlsplit(r['path']).path=='/api/search']
external = [r for r in requests if urlsplit(r['path']).path=='/api/external/search']
passed = (not external and probe.returncode == 0 and node.returncode == 0 and before == pins()
          and len(queries)>=4 and all(q['q']==['amberflow'] for q in queries)
          and any(q.get('page')==['2'] for q in queries)
          and sum(q.get('source')==['owned-nav-b'] for q in queries)>=2)
receipt = {'status':'PASS' if passed else 'FAIL','scope':'Unmodified Search service/UI in actual macOS WKWebView, local synthetic documents, nonpersistent store; no installed Browser or public deployment.','storeSeedRecords':25,'queryRequests':queries,'externalRequests':external,'webkitExit':probe.returncode,'serviceExit':node.returncode,'sourceDrift':[k for k,v in before.items() if pins().get(k)!=v],'appJS':before[str(service/'src/public/app.js')],'sourcePins':before}
(dest/'RESULT.json').write_text(json.dumps(receipt,indent=2)+'\n')
print(receipt['status'],len(queries),probe.returncode,node.returncode)
sys.exit(0 if passed else 1)

