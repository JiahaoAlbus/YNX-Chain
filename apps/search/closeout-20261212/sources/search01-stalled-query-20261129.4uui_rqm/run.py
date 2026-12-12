from pathlib import Path
import os,subprocess,sys,json,hashlib,time,signal
base=Path(__file__).resolve().parent;label=sys.argv[1];out=base/label;out.mkdir(mode=0o700);(out/'tmp').mkdir()
r=Path('/Users/YNX_ARCHIVE_OWNER/Desktop/YNX Final Worktrees/23-search/apps/search')
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
files=[r/'src/public/app.js',r/'test/e2e/response-order.spec.mjs',r/'src/store.js',r/'src/server.js',base/(label+'.config.mjs')]
inputs={str(p):sha(p) for p in files}
cmd=['node',str(r/'node_modules/@playwright/test/cli.js'),'test','--config',str(base/(label+'.config.mjs')),'--grep','a stalled submission' if label=='red' else 'a stalled (submission|source filter)']
t=time.monotonic();env=dict(os.environ,TMPDIR=str(out/'tmp'));env.pop('YNX_SEARCH_TEST_APP_JS',None)
with (out/'stdout').open('wb') as o,(out/'stderr').open('wb') as e:
 child=subprocess.Popen(cmd,cwd=r,env=env,stdout=o,stderr=e,start_new_session=True)
 try:child.wait(timeout=85)
 except subprocess.TimeoutExpired:
  os.killpg(child.pid,signal.SIGTERM)
  try:child.wait(timeout=8)
  except subprocess.TimeoutExpired:os.killpg(child.pid,signal.SIGKILL);child.wait(timeout=3)
receipt={'schema':'P05_SEARCH_STALLED_QUERY_E2E_V1','argv':cmd,'pid':child.pid,'waited':True,'exit':child.returncode,'seconds':time.monotonic()-t,'sources':inputs,'sourceDrift':[p for p,h in inputs.items() if sha(Path(p))!=h],'scope':'Original owned local Search server and original Store; browser response-delivery stall after real API response. Headless Chromium; no system WK, external provider or public requests.'}
(out/'RESULT.json').write_text(json.dumps(receipt,indent=2)+'\n');print(json.dumps(receipt))
