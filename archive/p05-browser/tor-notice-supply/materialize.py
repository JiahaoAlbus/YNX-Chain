from pathlib import Path
import hashlib,json,os,shutil,stat
ROOT=Path(__file__).resolve().parent
PRIOR=ROOT.parent/'tor-complete-notice-candidate-20261206.7u2jhzzm/Tor'
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
def main():
 os.umask(0o077)
 assert sha(PRIOR/'LICENSES/NOTICE-COVERAGE-v1.txt')=='2431ff363af1a2fa1226a074e6cb31dfc1195207ab6e6ff55f8461342eafa8e0'
 intake=json.loads((ROOT/'candidate/NOTICE-INTAKE.json').read_text());new=ROOT/'Tor';new.mkdir(mode=0o700)
 before={};modes={}
 for src in sorted(PRIOR.rglob('*')):
  assert not src.is_symlink()
  if not src.is_file():continue
  st=src.lstat();assert stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid() and st.st_nlink==1 and not st.st_mode&0o022
  n=str(src.relative_to(PRIOR));before[n]=sha(src);modes[n]=stat.S_IMODE(st.st_mode);dst=new/n;dst.parent.mkdir(parents=True,exist_ok=True,mode=0o700);shutil.copy2(src,dst);assert sha(dst)==before[n]
 added={}
 for row in intake['appendRecipe']:
  n=row['destinationRelative'];assert n.startswith('LICENSES/') and n.count('/')==1 and '..'not in n and n not in before
  src=ROOT/'candidate'/row['sourceRelative'];assert sha(src)==row['sha256'];dst=new/n;shutil.copy2(src,dst);dst.chmod(0o644);added[n]=row['sha256']
 n='LICENSES/NOTICE-COVERAGE-v1.txt';shutil.copy2(ROOT/'candidate'/n,new/n);(new/n).chmod(0o644)
 expected={**before,**added,n:intake['candidateCoverageSHA256']}
 assert set(expected)=={str(p.relative_to(new))for p in new.rglob('*')if p.is_file()}
 for name,pin in expected.items():assert sha(new/name)==pin
 for name in ['arti','lyrebird','manifest.json','public-bridges.json']:
  assert sha(new/name)==before[name] and stat.S_IMODE((new/name).stat().st_mode)==modes[name]
 v={'state':'OFFLINE_EXACT_VENDOR_NOTICE_SUPPLY_NOT_RELEASE_APPROVED','prior':str(PRIOR),'candidate':str(new),'priorFileCount':len(before),'candidateFileCount':len(expected),'priorFilesSHA256':before,'candidateFilesSHA256':expected,'addedMaterialSHA256':added,'candidateCoverageSHA256':intake['candidateCoverageSHA256'],'vendorOrSignatureChanged':False,'vendorModes':{n:oct(modes[n])for n in ['arti','lyrebird']},'legalClearance':'UNKNOWN','productionIsolationAdmission':False,'vendorExecuted':False,'applicationBuilt':False}
 (ROOT/'MATERIALIZATION.json').write_text(json.dumps(v,indent=2)+'\n')
 print(json.dumps({k:v[k]for k in ['state','candidate','priorFileCount','candidateFileCount','candidateCoverageSHA256','vendorModes']}))
if __name__=='__main__':main()
