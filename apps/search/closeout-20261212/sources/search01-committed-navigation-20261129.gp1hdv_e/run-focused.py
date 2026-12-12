from pathlib import Path
import argparse,os,subprocess,json,hashlib,time,signal
p=argparse.ArgumentParser();p.add_argument('--label',required=True);p.add_argument('--affected',action='store_true');a=p.parse_args()
base=Path(__file__).resolve().parent;out=base/a.label;out.mkdir(mode=0o700);(out/'tmp').mkdir()
repo=Path('/Users/YNX_ARCHIVE_OWNER/Desktop/YNX Final Worktrees/23-search/apps/search')
files=[repo/'src/public/app.js',repo/'test/e2e/committed-navigation.spec.mjs',repo/'src/store.js',repo/'src/server.js',base/'playwright.config.mjs']
inputs={str(f):hashlib.sha256(f.read_bytes()).hexdigest() for f in files}
cmd=['node',str(repo/'node_modules/@playwright/test/cli.js'),'test','--config',str(base/('affected.config.mjs' if a.affected else 'playwright.config.mjs'))];
if a.affected:cmd+=['--grep','an older real search response|an older failure|an open page removes|losing contact'];
t=time.monotonic()
with (out/'stdout').open('wb') as o,(out/'stderr').open('wb') as e:
 c=subprocess.Popen(cmd,cwd=repo,stdout=o,stderr=e,start_new_session=True,env=dict(os.environ,TMPDIR=str(out/'tmp')))
 try:c.wait(timeout=120)
 except subprocess.TimeoutExpired:os.killpg(c.pid,signal.SIGTERM);c.wait(timeout=8)
r={'schema':'P05_SEARCH_COMMITTED_NAVIGATION_E2E_V1','argv':cmd,'pid':c.pid,'exit':c.returncode,'waited':True,'seconds':time.monotonic()-t,'sources':inputs,'sourceDrift':[str(f) for f in files if hashlib.sha256(f.read_bytes()).hexdigest()!=inputs[str(f)]],'scope':'Actual original service + headless Chromium; synthetic local records, external endpoints intercepted, all non-service requests blocked','publicNetwork':False,'installedApp':False,'visibleGUI':False}
(out/'RESULT.json').write_text(json.dumps(r,indent=2)+'\n');print(json.dumps(r))
