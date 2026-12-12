#!/usr/bin/env python3
"""Exact cached QA module and numeric-loopback components, never a protected TLS acceptance."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import signal
import subprocess
import time

HERE=Path(__file__).resolve().parent
BASE=Path('@LOCAL_WORK_VOLUME@/YNX-large-work/coordination-v5-20261031/owners/P05/privacy-routing/nym-hostname-candidate-20261121/release')
TOOL=BASE.parent.parent/'supply/nym/tooling/rustup/toolchains/1.94.0-aarch64-apple-darwin/bin/rustc'

def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def main():
    cli=argparse.ArgumentParser();cli.add_argument('--out',type=Path,required=True);args=cli.parse_args();os.umask(0o077)
    args.out.mkdir(mode=0o700);started=time.monotonic();initial=os.statvfs(args.out);first=None;steps=[];cancelled=False
    def cancel(*_):
        nonlocal cancelled
        cancelled=True
    signal.signal(signal.SIGINT,cancel);signal.signal(signal.SIGTERM,cancel)
    def gate():
        if cancelled:raise RuntimeError('caller-cancelled')
        if time.monotonic()-started>60:raise RuntimeError('work-deadline-60s')
        for path,limit in [(Path('@LOCAL_HOME@'),2415919104),(args.out,16*1024**3)]:
            v=os.statvfs(path)
            if v.f_bavail*v.f_frsize<limit:raise RuntimeError('resource-floor')
        pressure=subprocess.run(['/usr/bin/memory_pressure','-Q'],capture_output=True,text=True,timeout=3)
        import re
        match=re.search(r'System-wide memory free percentage:\s*(\d+)%',pressure.stdout)
        if pressure.returncode or not match or int(match[1])<20:raise RuntimeError('memory-pressure-floor')
        files=[p.stat() for p in args.out.rglob('*') if p.is_file()]
        if max(sum(s.st_size for s in files),sum(s.st_blocks*512 for s in files))>128*1024**2:raise RuntimeError('own-output-budget')
    try:gate()
    except BaseException as e:
        (args.out/'RESULT.json').write_text(json.dumps({'firstFailure':{'type':type(e).__name__,'message':str(e)},'homeFreeBytes':os.statvfs('@LOCAL_HOME@').f_bavail*os.statvfs('@LOCAL_HOME@').f_frsize,'steps':[],'publicRequests':0})+'\n')
        raise
    helper=HERE.parent/'body-idle-observation/test-body-idle-observation.py'
    spec=importlib.util.spec_from_file_location('original_deps',helper);dep=importlib.util.module_from_spec(spec);spec.loader.exec_module(dep)
    roots=dep.dependencies(BASE/'target/release')
    fingerprint=BASE/'target/release/.fingerprint'
    cli_builds=[json.loads(p.read_text()) for p in fingerprint.glob('nym-socks5-client-*/bin-nym-socks5-client.json') if '"ynx-qa-directory"' in json.loads(p.read_text())['features']]
    assert len(cli_builds)==1
    def direct(name):
        value=next(row[3] for row in cli_builds[0]['deps'] if row[1]==name)
        matches=[BASE/'target/release/deps'/('lib'+name+'-'+p.parent.name.rsplit('-',1)[1]+'.rlib') for p in fingerprint.glob('*/lib-'+name) if int.from_bytes(bytes.fromhex(p.read_text().strip()),'little')==value]
        assert len(matches)==1 and matches[0].is_file();return matches[0]
    roots['time']=direct('time');roots['nym_validator_client']=direct('nym_validator_client')
    source=HERE/'overlay/common/http-api-client/src/qa_directory.rs';fixture=HERE/'recovery_checks.rs.in';epoch=BASE/'source/clients/socks5/src/commands/qa_epoch_diagnostic.rs'
    cli_source=BASE/'source/clients/socks5/src/commands/qa_directory.rs'
    inputs=[source,fixture,epoch,cli_source,TOOL,helper,*roots.values()];pins={str(p):sha(p) for p in inputs}
    (args.out/'candidate.rs').write_text(source.read_text()+'\n'+fixture.read_text())
    (args.out/'epoch.rs').write_text(epoch.read_text())
    (args.out/'runner.rs').write_text('pub use original_http::{expiry_deadline,tls,reviewed_network};\n#[path="candidate.rs"] mod candidate;\n#[path="epoch.rs"] mod epoch;\nfn main(){tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap().block_on(candidate::recovery_fixture());let now=time::OffsetDateTime::now_utc();let e=serde_json::json!({"total_elapsed_epochs":2,"current_epoch_start":(now-time::Duration::seconds(1)).format(&time::format_description::well_known::Rfc3339).unwrap(),"epoch_length":{"secs":3600,"nanos":0}});assert_eq!(epoch::inspect(1,now,&e,now).legacy_error,Some("qa-directory-stale-epoch"));assert!(epoch::inspect(2,now,&e,now).legacy_error.is_none());println!("PASS actual_epoch_guard_still_rejects_mismatch_after_recovery");}\n')
    original_cli=cli_source.read_text()
    metadata_function=original_cli[original_cli.index('fn same_metadata('):original_cli.index('/// A DATA-only codec')]
    wrapper=args.out/'runner.rs'
    current=wrapper.read_text().replace('fn main(){',metadata_function+'\nfn main(){')
    current=current.replace('println!("PASS actual_epoch_guard_still_rejects_mismatch_after_recovery");', 'println!("PASS actual_epoch_guard_still_rejects_mismatch_after_recovery");let stamp=now.format(&time::format_description::well_known::Rfc3339).unwrap();let mut value=serde_json::json!({"status":null,"absolute_epoch_id":2,"rotation_id":0,"refreshed_at":stamp});let initial:nym_validator_client::nym_nodes::NodesResponseMetadata=serde_json::from_value(value.clone()).unwrap();value["absolute_epoch_id"]=3.into();let changed=serde_json::from_value(value).unwrap();assert!(!same_metadata(&Some(initial),&changed));println!("PASS actual_Basic_pagination_rejects_changed_epoch_metadata");')
    wrapper.write_text(current)
    binary=args.out/'body-recovery-controls'
    argv=[str(TOOL),'--edition=2021','--cfg','test','-C','panic=abort','-C','strip=none','-L','dependency='+str(BASE/'target/release/deps'),str(args.out/'runner.rs'),'-o',str(binary)]
    argv += [v for name,path in roots.items() for v in ('--extern',name+'='+str(path))]
    try:
        for label,command,cap in [('compile',argv,45),('fixture',[str(binary)],10)]:
            gate()
            with (args.out/(label+'.stdout')).open('xb') as stdout,(args.out/(label+'.stderr')).open('xb') as stderr:
                p=subprocess.Popen(command,stdin=subprocess.DEVNULL,stdout=stdout,stderr=stderr,start_new_session=True)
                step={'label':label,'pid':p.pid,'pgid':p.pid,'argv':command};steps.append(step);begin=time.monotonic();peak=0
                try:
                    while p.poll() is None:
                        gate()
                        if time.monotonic()-begin>cap:raise RuntimeError(label+'-deadline')
                        rows=subprocess.run(['/bin/ps','-axo','pid=,pgid=,rss='],capture_output=True,text=True,timeout=2)
                        if rows.returncode:raise RuntimeError('resource-observation-failed')
                        rss=sum(int(row.split()[2])*1024 for row in rows.stdout.splitlines() if len(row.split())==3 and int(row.split()[1])==p.pid)
                        peak=max(peak,rss)
                        if peak>768*1024**2:raise RuntimeError('own-group-RSS')
                        time.sleep(.08)
                    p.wait()
                finally:
                    if p.poll() is None:
                        if os.getpgid(p.pid)==p.pid:os.killpg(p.pid,signal.SIGINT)
                        try:p.wait(timeout=5)
                        except subprocess.TimeoutExpired:
                            if os.getpgid(p.pid)==p.pid:os.killpg(p.pid,signal.SIGKILL)
                            p.wait(timeout=5)
                    step.update(exit=p.returncode,reaped=True,elapsed=time.monotonic()-begin,peakRSSBytes=peak)
                if p.returncode:raise RuntimeError(label+'-exit-'+str(p.returncode))
        assert pins=={str(p):sha(p) for p in inputs}
        gate();print((args.out/'fixture.stdout').read_text())
    except BaseException as e:
        first={'type':type(e).__name__,'message':str(e)};raise
    finally:
        (args.out/'RESULT.json').write_text(json.dumps({'sourcePins':pins,'steps':steps,'firstFailure':first,'publicRequests':0,'component':'loopback HTTP; production HTTPS factory unchanged','vendorRebuilt':False,'durationSeconds':time.monotonic()-started},indent=2)+'\n')
if __name__=='__main__':main()
