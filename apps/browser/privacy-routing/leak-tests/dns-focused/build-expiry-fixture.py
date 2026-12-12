#!/usr/bin/env python3
"""New expiry delta only, reusing exact prior C deps plus cached reqwest0.11. No cargo/vendor build."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess

HERE=Path(__file__).resolve().parent
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('--prior-build',required=True,type=Path);p.add_argument('--vendor-deps',required=True,type=Path);p.add_argument('--output',required=True,type=Path);a=p.parse_args()
    assert a.output.is_absolute() and not a.output.exists();a.output.mkdir(mode=0o700)
    prior=json.loads(a.prior_build.read_text());command=prior['commands'][-1].copy();roots={}
    for i,value in enumerate(command):
        if value=='--extern':
            name,path=command[i+1].split('=',1);roots[name]=path
    candidates=[]
    for path in a.vendor_deps.glob('libreqwest-*.rlib'):
        d=path.with_name(path.name[3:-5]+'.d')
        if d.is_file() and '/reqwest-0.11.27/src/' in d.read_text():candidates.append(path)
    assert candidates
    selected=max(candidates,key=lambda x:x.stat().st_mtime_ns);copy=a.output/selected.name;shutil.copyfile(selected,copy);assert sha(copy)==sha(selected)
    fingerprints=a.vendor_deps.parent/'.fingerprint'
    def metadata(path):return json.loads((fingerprints/path.name[3:-5]/'lib-reqwest.json').read_text())
    def dep(record,name):return next(x[3] for x in record['deps'] if x[1]==name)
    eleven=metadata(selected);tokio_fp=dep(eleven,'tokio')
    # Test/release profiles can contain distinct Tokio reactor TLS slots. Pick one coherent
    # production dependency graph for both reqwest versions, never a latest-mtime mixture.
    thirteen=[]
    for path in a.vendor_deps.glob('libreqwest-*.rlib'):
        d=path.with_name(path.name[3:-5]+'.d')
        if d.is_file() and '/reqwest-0.13.4/src/' in d.read_text() and dep(metadata(path),'tokio')==tokio_fp:thirteen.append(path)
    assert thirteen;selected13=max(thirteen,key=lambda x:x.stat().st_mtime_ns);record13=metadata(selected13)
    roots={'serde_json':roots['serde_json'],'reqwest':str(selected13)}
    for name,expected in [('tokio',tokio_fp),('rustls',dep(record13,'rustls'))]:
        matches=[]
        for file in fingerprints.glob('*/lib-'+name):
            if int.from_bytes(bytes.fromhex(file.read_text().strip()),'little')==expected:
                matches.append(a.vendor_deps/('lib'+name+'-'+file.parent.name.rsplit('-',1)[1]+'.rlib'))
        assert len(matches)==1;roots[name]=str(matches[0])
    coherent={}
    for name,path in roots.items():
        original=Path(path);local=a.output/original.name;shutil.copyfile(original,local);assert sha(local)==sha(original);roots[name]=str(local);coherent[name]={'path':str(original),'sha256':sha(original)}
    obj=a.output/'ResolverTripwire.o';commands=[['xcrun','clang','-std=c11','-c',str(HERE/'ResolverTripwire.c'),'-o',str(obj)]];subprocess.run(commands[-1],check=True)
    binary=a.output/'P05ExpiryDeltaFixture';commands.append([prior['rustc'],'--edition=2021','--crate-name','p05_expiry_delta_fixture','-C','strip=none','-C','panic=abort','-L','dependency='+str(a.output),'-L','dependency='+str(a.vendor_deps),'-C','link-arg='+str(obj),str(HERE/'expiry-fixture.rs'),'-o',str(binary)]+[v for name,path in roots.items() for v in ['--extern',name+'='+path]]+['--extern','reqwest_011='+str(copy)])
    r=subprocess.run(commands[-1],capture_output=True,text=True);(a.output/'compile.stdout').write_text(r.stdout);(a.output/'compile.stderr').write_text(r.stderr)
    receipt={'schema':'P05_ABSOLUTE_EXPIRY_DELTA_BUILD_V1','commands':commands,'priorBuild':str(a.prior_build),'priorBuildSHA256':sha(a.prior_build),'reqwest011':{'path':str(selected),'copy':str(copy),'sha256':sha(copy)},'coherentProductionDependencies':coherent,'sharedTokioFingerprint':tokio_fp,'inputs':{name:sha(HERE/name) for name in ['expiry-fixture.rs','expiry_deadline.rs','ResolverTripwire.c','build-expiry-fixture.py']},'exitCode':r.returncode,'vendorBuiltOrRun':False}
    if r.returncode==0:receipt.update(binary=str(binary),binarySHA256=sha(binary))
    (a.output/'build-receipt.json').write_text(json.dumps(receipt,indent=2)+'\n');r.check_returncode();print(json.dumps({'receipt':str(a.output/'build-receipt.json'),'binary':str(binary)}))
if __name__=='__main__':main()
