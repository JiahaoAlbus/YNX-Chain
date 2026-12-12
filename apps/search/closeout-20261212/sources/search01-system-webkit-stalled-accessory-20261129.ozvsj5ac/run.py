from pathlib import Path
from hashlib import sha256
import json,os,selectors,subprocess,sys,time,signal
from urllib.parse import urlsplit,parse_qs
p=Path(__file__).resolve().parent
service=Path('/Users/YNX_ARCHIVE_OWNER/Desktop/YNX Final Worktrees/23-search/apps/search')
sources=[*sorted(x for x in (service/'src').rglob('*') if x.is_file()),p/'SearchStallCheck.swift',p/'seed-and-stall.mjs',p/'run.py']
def digest(f):return sha256(f.read_bytes()).hexdigest()
before={str(f):digest(f) for f in sources}
cache='/Volumes/YNX_ARCHIVE_VOLUME/YNX-large-work/coordination-v5-20261031/owners/P05/macos-popup-close-20261129.wgRoKvUi/after/cache'
cmd=['xcrun','swiftc','-j','1','-parse-as-library','-swift-version','6','-module-cache-path',cache,str(p/'SearchStallCheck.swift'),'-framework','WebKit','-framework','AppKit','-o',str(p/'SearchStallCheck')]
children=[];first=None;probe=None;node=None

def stop(child):
 if child.poll() is None:
  child.terminate()
  try:child.wait(timeout=5)
  except subprocess.TimeoutExpired:child.kill();child.wait(timeout=3)

def execute(argv,name,timeout,**kwargs):
 with (p/(name+'.stdout')).open('w') as out,(p/(name+'.stderr')).open('w') as err:
  child=subprocess.Popen(argv,stdout=out,stderr=err,**kwargs);children.append((name,child));t=time.monotonic()
  try:child.wait(timeout=timeout)
  finally:stop(child)
  return child,{'pid':child.pid,'waited':True,'exit':child.returncode,'seconds':time.monotonic()-t,'argv':argv}
compileResult=None;probeResult=None;nodeResult=None
start=time.monotonic()
try:
 compiled,compileResult=execute(cmd,'compile',60)
 if compiled.returncode!=0:raise RuntimeError('single-file compile failed')
 request_log=p/'requests.jsonl'
 env={'PATH':os.environ['PATH'],'HOME':str(p),'TMPDIR':str(p),'YNX_SEARCH_DATA_PATH':str(p/'owned-index.json'),'YNX_REQUEST_LOG':str(request_log),'YNX_SEARCH_STRUCTURED_LOGS':'off'}
 with (p/'service.stderr').open('w') as errors:
  # Preserve the seed module's original relative import against the service cwd.
  node=subprocess.Popen(['node','--input-type=module','-e',(p/'seed-and-stall.mjs').read_text()],cwd=service,stdout=subprocess.PIPE,stderr=errors,env=env,text=True);children.append(('service',node))
  try:
   with selectors.DefaultSelector() as selector:
    selector.register(node.stdout,selectors.EVENT_READ)
    if not selector.select(timeout=12):raise RuntimeError('service startup timeout')
    origin=node.stdout.readline().strip()
   if not origin.startswith('http://127.0.0.1:'):raise RuntimeError('service startup failed')
   probe,probeResult=execute([str(p/'SearchStallCheck'),origin],'webkit',45)
  finally:
   stop(node);node.stdout.close();nodeResult={'pid':node.pid,'waited':True,'exit':node.returncode}
except BaseException as error:first={'type':type(error).__name__,'reason':str(error)}
finally:
 for _,child in children:stop(child)
rows=[json.loads(line) for line in (p/'requests.jsonl').read_text().splitlines()] if (p/'requests.jsonl').exists() else []
requests=[r for r in rows if r['event']=='request']
queries=[parse_qs(urlsplit(r['path']).query) for r in requests if urlsplit(r['path']).path=='/api/search']
external=[r for r in requests if urlsplit(r['path']).path=='/api/external/search']
stalled=[r for r in rows if r['event']=='stalledResponseClosed']
finished=[r for r in rows if r['event']=='originalResponseFinished']
sourceDrift=[f for f,h in before.items() if digest(Path(f))!=h]
passed=(not first and probeResult and probeResult['exit']==0 and nodeResult and nodeResult['exit']==0 and len(queries)==2 and all(q['q']==['amberflow'] for q in queries) and not external and len(stalled)==1 and stalled[0]['headersSent'] is False and stalled[0]['writableEnded'] is False and len(finished)==1 and finished[0]['ordinal']==2 and finished[0]['statusCode']==200 and not sourceDrift)
result={'schema':'P05_SEARCH_SYSTEM_WK_STALLED_TRANSPORT_V1','status':'PASS' if passed else 'FAIL','scope':'Actual macOS WKWebView with original Search UI/service and owned synthetic records. First accepted loopback request sends no HTTP response; Retry dispatches to original server listener. No client route/JS transport mock, public network, visible user window or installed Browser claim.','firstCause':first,'compile':compileResult,'webkit':probeResult,'service':nodeResult,'queryRequests':queries,'externalRequests':external,'stalledResponseClosed':stalled,'originalResponseFinished':finished,'sourceDrift':sourceDrift,'sourcePins':before,'binarySHA256':digest(p/'SearchStallCheck') if (p/'SearchStallCheck').exists() else None,'activeOwnedChildren':[name for name,c in children if c.poll() is None],'seconds':time.monotonic()-start}
(p/'RESULT.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result,ensure_ascii=False));sys.exit(0 if passed else 1)
