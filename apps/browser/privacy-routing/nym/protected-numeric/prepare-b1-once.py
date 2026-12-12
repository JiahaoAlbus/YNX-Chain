#!/usr/bin/env python3
"""One fresh-role controlled B1 preparation. No init, key regeneration, config rewrite or exit cycling."""
import argparse,datetime,fcntl,hashlib,ipaddress,json,os,sqlite3,stat,subprocess,time,uuid
from pathlib import Path
BASE=Path('@LOCAL_WORK_VOLUME@/YNX-large-work/coordination-v5-20261031/owners/P05/privacy-routing/supply/nym')
PROFILE=Path.home()/'.nym/socks5-clients/ynx-route-free-test-20261031-b1'
BINARY=BASE/'protected-numeric-overlay/runtime-82d716b1bad7ca8a5f0b6ca6f6060b3d8d2dcc6449ec7478db7b4cfbc75fab28/nym-socks5-client'
EXPECTED_BINARY='82d716b1bad7ca8a5f0b6ca6f6060b3d8d2dcc6449ec7478db7b4cfbc75fab28'
def sha(b):return hashlib.sha256(b).hexdigest()
def hashes():
 expected=json.loads((BASE/'backend-20261031T154411Z/profile-before.json').read_text());result={}
 for name,pin in expected.items():
  p=PROFILE/name;s=p.lstat()
  if not stat.S_ISREG(s.st_mode) or s.st_uid!=os.getuid() or s.st_nlink!=1:raise RuntimeError('Unsafe original profile object')
  result[name]=sha(p.read_bytes())
  if result[name]!=pin:raise RuntimeError('Original keys/config do not match last clean B1 record')
 return result

def registrations():
 # Immutable SQLite deliberately ignores WAL and can hide a completed official append.
 # A read-only URI observes the original database's committed WAL without copying it.
 c=sqlite3.connect((PROFILE/'data/gateways_registrations.sqlite').as_uri()+'?mode=ro',uri=True)
 c.create_function('ynx_sha256',1,lambda b:sha(b if isinstance(b,bytes) else str(b).encode()))
 rows=c.execute('SELECT gateway_id_bs58,ynx_sha256(derived_aes256_gcm_siv_key),gateway_listener,fallback_listener,expiration_timestamp FROM remote_gateway_details').fetchall()
 active=c.execute('SELECT active_gateway_id_bs58 FROM active_gateway WHERE id=0').fetchone()[0];c.close()
 return {r[0]:{'sharedKeySHA256':r[1],'listener':r[2],'fallback':r[3],'expiration':r[4]} for r in rows},active

def main():
 global BINARY,EXPECTED_BINARY
 p=argparse.ArgumentParser();p.add_argument('--fetch-script',type=Path,required=True);p.add_argument('--out',type=Path,required=True);p.add_argument('--binary',type=Path);p.add_argument('--sha256');p.add_argument('--previous-selection',type=Path);a=p.parse_args()
 if bool(a.binary)!=bool(a.sha256):raise RuntimeError('Both binary and SHA are required')
 if a.binary:BINARY=a.binary;EXPECTED_BINARY=a.sha256
 if sha(BINARY.read_bytes())!=EXPECTED_BINARY:raise RuntimeError('Binary pin changed')
 a.out.mkdir(mode=0o700,parents=False,exist_ok=False)
 # All directory effects are public HTTPS GET in a new empty HOME before B1 is locked/read.
 fetched=subprocess.run(['node',str(a.fetch_script),str(BINARY)],stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,timeout=105)
 (a.out/'directory-supervisor.log').write_text(fetched.stdout+fetched.stderr)
 if fetched.returncode:raise RuntimeError('Fresh protected directory failed; B1 not touched')
 directory=Path(json.loads(fetched.stdout.strip().splitlines()[-1])['out'])
 basic=json.loads((directory/'basic.json').read_bytes());described=json.loads((directory/'described.json').read_bytes());epoch=json.loads((directory/'epoch.json').read_bytes())
 def page(v):
  rows=v['data'];pg=v['pagination']
  if pg['page']!=0 or pg['total']!=len(rows):raise RuntimeError('Incomplete directory')
  return rows
 nodes=page(basic['nodes']);details=page(described);now=datetime.datetime.now(datetime.timezone.utc)
 start=datetime.datetime.fromisoformat(epoch['current_epoch_start'].replace('Z','+00:00'));length=epoch['epoch_length'];end=start+datetime.timedelta(seconds=length['secs'])
 if (basic['metadata']['status'] is not None or basic['metadata']['absolute_epoch_id']!=epoch['total_elapsed_epochs'] or length['nanos']!=0
     or not 600<=length['secs']<=86400 or not start<=now or now+datetime.timedelta(seconds=300)>=end):raise RuntimeError('Current epoch absent/expiring; no B1 operation')
 previous=json.loads((a.previous_selection or BASE/'backend-20261031T154411Z/selection.json').read_text())
 before=hashes();fd=os.open(PROFILE/'.ynx-run.lock',os.O_RDWR|os.O_NOFOLLOW|os.O_CLOEXEC);fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
 try:
  if hashes()!=before:raise RuntimeError('Original changed before ownership')
  registered,active=registrations();by_id={n['node_id']:n for n in nodes}
  def detail(n):
   matches=[d['description'] for d in details if d['node_id']==n['node_id'] and d['description']['host_information']['keys']['ed25519']==n['ed25519_identity_pubkey']]
   if len(matches)!=1:raise RuntimeError('Ambiguous node description')
   return matches[0]
  entries=[];exits=[]
  for n in nodes:
   if n['role']=='EntryGateway' and n['supported_roles']['entry']:
    try:
     h=detail(n)['host_information'];e=n['entry'];ips=n['ip_addresses'];endpoint='wss://'+e['hostname']+':'+str(e['wss_port'])
     if not ips or set(ips)!=set(h['ip_address']) or h['hostname']!=e['hostname'] or not all(ipaddress.ip_address(ip).is_global for ip in ips):continue
     identity=n['ed25519_identity_pubkey'];old=registered.get(identity)
     if old and (old['listener'].rstrip('/')!=endpoint.rstrip('/') or old['fallback'] is not None):continue
     entries.append((0 if identity==active else 1 if old else 2,-float(n['performance']),n['node_id'],n))
    except (KeyError,ValueError,RuntimeError,TypeError):continue
   if n['role']=='ExitGateway' and n['supported_roles']['exit_nr']:
    try:
     address=detail(n)['network_requester']['address']
     if address.split('@')[-1]!=n['ed25519_identity_pubkey']:continue
     exits.append((0 if address==previous['requester'] else 1,-float(n['performance']),n['node_id'],n,address))
    except (KeyError,ValueError,RuntimeError,TypeError):continue
  if not entries or not exits:raise RuntimeError('No exact current entry/exit pair')
  entry=min(entries)[-1];exit_row=min(exits);exit_node=exit_row[-2];requester=exit_row[-1];identity=entry['ed25519_identity_pubkey']
  # Exactly one initial choice is persisted BEFORE any gateway append or search. No loop/retry selection.
  selection={'entryID':entry['node_id'],'entryIdentity':identity,'entry':entry['entry'],'entryIPs':entry['ip_addresses'],'requesterID':exit_node['node_id'],'requester':requester,'epoch':epoch['total_elapsed_epochs'],'validUntil':(end-datetime.timedelta(seconds=60)).isoformat(),'directory':str(directory)}
  (a.out/'selection.json').write_text(json.dumps(selection,indent=2)+'\n')
  endpoints=[{'purpose':'directoryHTTPS','scheme':'https','host':'validator.nymtech.net','port':443,'addresses':['92.39.63.14']},
   {'purpose':'chainRPC','scheme':'https','host':'rpc.nymtech.net','port':443,'addresses':['194.182.169.49','91.92.200.116','2a04:c43:e00:6f28:400:d8ff:fe00:1483','2a04:c46:e00:6f28:4b3:68ff:fe00:460']},
   {'purpose':'gatewayWSS','scheme':'wss','host':entry['entry']['hostname'],'port':entry['entry']['wss_port'],'addresses':entry['ip_addresses']}]
  def policy(name):
   run_id='b1-numeric-'+str(uuid.uuid4());issued=int(time.time());value={'schema':'YNX_NYM_REVIEWED_NETWORK_V1','runID':run_id,'stage':'route-runtime','issuedAt':issued,'expiresAt':int((end-datetime.timedelta(seconds=60)).timestamp()),'directoryEpoch':epoch['total_elapsed_epochs'],'directorySHA256':[sha((directory/(n+'.json')).read_bytes()) for n in ['basic','described','epoch']],'entryIdentity':identity,'endpoints':endpoints}
   file=a.out/(name+'.json');file.write_text(json.dumps(value));file.chmod(0o600)
   return run_id,file,sha(file.read_bytes())
  op={'state':'preflight_complete','profilePath':str(PROFILE),'beforeHashes':before,'registeredBefore':registered,'activeBeforeSHA256':sha(active.encode()),'directory':str(directory),'epoch':epoch['total_elapsed_epochs'],'entryNodeID':entry['node_id'],'exitNodeID':exit_node['node_id'],'selectionCount':1,'selectionReason':'prefer still-current existing registrations and prior NR, else highest actual assigned role; no response/CAPTCHA cycling','newGatewayRows':[]}
  def save():(a.out/'operation.json').write_text(json.dumps(op,indent=2)+'\n')
  save()
  if identity!=active:
   run_id,file,digest=policy('gateway-network');command=[str(BINARY),'--no-banner','--ynx-reviewed-network',str(file),'--ynx-reviewed-network-sha256',digest,'--ynx-reviewed-run-id',run_id]
   if identity in registered:command+=['switch-gateway','--id',PROFILE.name,'--gateway-id',identity];op['gatewayAction']='switch_registered'
   else:command+=['add-gateway','--id',PROFILE.name,'--gateway-id',identity,'--force-tls-gateway','--output','json'];op['gatewayAction']='normal_append'
   op['gatewayCommand']=command;op['state']='UNKNOWN_gateway_effect';save()
   with (a.out/'gateway-stdout.json').open('wb') as out,(a.out/'gateway-stderr.log').open('wb') as err:
    child=subprocess.Popen(command,env={'PATH':'/usr/bin:/bin','HOME':str(Path.home()),'RUST_LOG':'info','NO_COLOR':'1'},stdin=subprocess.DEVNULL,stdout=out,stderr=err)
    op['gatewayPID']=child.pid;save()
    try:code=child.wait(timeout=60)
    except subprocess.TimeoutExpired:
     child.send_signal(__import__('signal').SIGINT)
     try:code=child.wait(timeout=10)
     except subprocess.TimeoutExpired:child.kill();code=child.wait(timeout=5)
    op.update(gatewayExit=code,gatewayChildReaped=child.poll() is not None);save()
   after,active_after=registrations();op['afterHashes']=hashes();op['originalRowsUnchanged']=all(after.get(k)==v for k,v in registered.items());op['newGatewayRows']=[sha(k.encode()) for k in set(after)-set(registered)];save()
   if code!=0 or not op['originalRowsUnchanged'] or op['afterHashes']!=before or active_after!=identity:raise RuntimeError('Gateway effect failed/UNKNOWN; no replay or run')
  run_id,file,digest=policy('run-network');op.update(state='prepared_once',policy=str(file),policySHA256=digest,runID=run_id,afterHashes=hashes(),keysConfigUnchanged=hashes()==before);save()
  print(json.dumps({'state':op['state'],'out':str(a.out),'epoch':op['epoch'],'entryNodeID':op['entryNodeID'],'exitNodeID':op['exitNodeID'],'gatewayAction':op.get('gatewayAction','unchanged'),'keysConfigUnchanged':op['keysConfigUnchanged']}),flush=True)
 finally:fcntl.flock(fd,fcntl.LOCK_UN);os.close(fd)
if __name__=='__main__':main()
