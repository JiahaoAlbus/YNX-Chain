from pathlib import Path
import argparse,os,subprocess,json,hashlib,time,signal
p=argparse.ArgumentParser();p.add_argument('--label',required=True);p.add_argument('--old',action='store_true');a=p.parse_args()
base=Path(__file__).resolve().parent;out=base/a.label;out.mkdir(mode=0o700);(out/'tmp').mkdir()
repo=Path('/Users/YNX_ARCHIVE_OWNER/Desktop/YNX Final Worktrees/23-search/apps/search')
files=[repo/'src/public/app.js',repo/'test/e2e/committed-navigation.spec.mjs',repo/'src/store.js',repo/'src/server.js',base/'playwright.config.mjs']
inputs={str(f):hashlib.sha256(f.read_bytes()).hexdigest() for f in files}
cmd=['node',str(repo/'node_modules/@playwright/test/cli.js'),'test','--config',str(base/'playwright.config.mjs'),'--grep','cached return retires' if a.old else 'cached return retires|leaving and returning']
env=dict(os.environ,TMPDIR=str(out/'tmp'));env.pop('YNX_SEARCH_TEST_APP_JS',None)
if a.old:env['YNX_SEARCH_TEST_APP_JS']=str(base/'before-app.js');inputs[str(base/'before-app.js')]=hashlib.sha256((base/'before-app.js').read_bytes()).hexdigest()
t=time.monotonic()
with (out/'stdout').open('wb') as o,(out/'stderr').open('wb') as e:
 c=subprocess.Popen(cmd,cwd=repo,stdout=o,stderr=e,start_new_session=True,env=env)
 try:c.wait(timeout=60)
 except subprocess.TimeoutExpired:os.killpg(c.pid,signal.SIGTERM);c.wait(timeout=8)
r={'schema':'P05_SEARCH_WK_RETURN_CONTROL_E2E_V1','argv':cmd,'pid':c.pid,'exit':c.returncode,'waited':True,'seconds':time.monotonic()-t,'sources':inputs,'sourceDrift':[p for p,h in inputs.items() if hashlib.sha256(Path(p).read_bytes()).hexdigest()!=h],'historicalAppOverride':a.old,'scope':'Actual local service + Chromium; one controlled persisted-pageshow/old-node reset, one real leave/back; no system WK or public requests'}
(out/'RESULT.json').write_text(json.dumps(r,indent=2)+'\n');print(json.dumps(r))
