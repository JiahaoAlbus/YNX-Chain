from pathlib import Path
import concurrent.futures,datetime,hashlib,json,subprocess,time,sys,os
ROOT=Path(__file__).resolve().parent
items=json.loads(Path(sys.argv[1]).read_text())
phase=Path(sys.argv[1]).stem
out=ROOT/phase;out.mkdir(mode=0o700)
def fetch(item):
 name,url=item;argv=['/usr/bin/curl','--fail-with-body','--silent','--show-error','--location','--proto','=https','--proto-redir','=https','--max-redirs','3','--connect-timeout','6','--max-time','20','--max-filesize','2000000','--dump-header',str(out/(name+'.headers')),'--output',str(out/(name+'.body')),'--write-out','%{http_code}\n%{url_effective}\n',url];st=time.monotonic()
 with (out/(name+'.stdout')).open('xb')as so,(out/(name+'.stderr')).open('xb')as se:
  p=subprocess.Popen(argv,stdout=so,stderr=se,start_new_session=True)
  try:p.wait(timeout=24)
  except subprocess.TimeoutExpired:p.kill();p.wait(timeout=3)
 row=dict(name=name,url=url,argv=argv,pid=p.pid,originalWait=p.returncode,reaped=True,elapsedSeconds=time.monotonic()-st,stdout=(out/(name+'.stdout')).read_text(),TLSVerificationBypass=False)
 body=out/(name+'.body')
 if body.exists():row.update(bodySHA256=hashlib.sha256(body.read_bytes()).hexdigest(),bodyBytes=body.stat().st_size)
 for f in out.glob(name+'.*'):f.chmod(0o600)
 return row
with concurrent.futures.ThreadPoolExecutor(max_workers=4)as pool:rows=list(pool.map(fetch,items))
(ROOT/(phase+'-RESULT.json')).write_text(json.dumps({'atUTC':datetime.datetime.now(datetime.timezone.utc).isoformat(),'requests':rows,'allOriginalWaitsReaped':True},indent=2)+'\n')
print(json.dumps([{k:r.get(k)for k in ['name','pid','originalWait','stdout','bodySHA256','bodyBytes']}for r in rows],indent=2))
