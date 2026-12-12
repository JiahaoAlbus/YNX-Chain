#!/usr/bin/env python3
import argparse,hashlib,json,pathlib,shutil,sys

def sha(p):
 h=hashlib.sha256()
 with p.open('rb') as f:
  for b in iter(lambda:f.read(1048576),b''):h.update(b)
 return h.hexdigest()
def external_reason(original,name):
 rel=pathlib.PurePosixPath(name)
 if 'local-maven-repo' in rel.parts:return 'generated local Maven material'
 if original.suffix.lower() in {'.png','.webp','.jpg','.jpeg','.jar','.aar','.so','.apk','.hbc','.ico','.icns','.map'}:return 'binary or generated material'
 if any(x in name.lower() for x in ['.keystore','.jks','.pem','.p12','.sqlite','.db','.env']):return 'sensitive or data material'
 try:original.read_bytes().decode('utf-8')
 except UnicodeDecodeError:return 'non-text material'
 return None
def main():
 p=argparse.ArgumentParser();p.add_argument('--build',required=True,type=pathlib.Path);p.add_argument('--output',required=True,type=pathlib.Path);p.add_argument('--verify',action='store_true');a=p.parse_args()
 pins={'CLIENT_SOURCE_SELECTION.json':'a83aa388f6be9c95878c8bbb39ba72d1d3f33dd552c6bdf376b669940a013cf5','FRONTEND_PINS.json':'9e61bdea771ca381f14fd73f40e27c92588f0874099127f4f94ed57205a38e1f','RESULT.json':'78e600d854dc64def5ceb971361b4027b8f58a5df4694aef0e373a82e7f73481'}
 for name,expected in pins.items():
  if sha(a.build/name)!=expected:raise SystemExit('input mismatch: '+name)
 selection=json.loads((a.build/'CLIENT_SOURCE_SELECTION.json').read_text()); result=json.loads((a.build/'RESULT.json').read_text()); overlay={r['path']:r['after'] for r in result['inputs']['overlay']}; src=a.build/'product/apps/social'; out=a.output/'source'; manifest=a.output/'SOURCE_MANIFEST.json'
 if a.verify:
  m=json.loads(manifest.read_text());expected={x['path']:x['sha256'] for x in m['included']}; recorded={x['path']:x['sha256'] for x in m['included']+m['external']}; selected={x['path']:overlay.get(x['path'],x['sha256']) for x in selection['files']}; actual={str(x.relative_to(out)) for x in out.rglob('*') if x.is_file() or x.is_symlink()};errors=[]
  if m['sourceSelectionSha256'] != sha(a.build/'CLIENT_SOURCE_SELECTION.json') or m['frontendPinsSha256'] != sha(a.build/'FRONTEND_PINS.json') or recorded != selected: errors.append('<input manifest mismatch>')
  # A mutable output manifest cannot decide whether a pinned input is source.
  # Reclassify against the exact selected build inputs before trusting it.
  included=set(expected); external={x['path'] for x in m['external']}
  if included & external or len(included)!=len(m['included']) or len(external)!=len(m['external']) or len(included)+len(external)!=len(selected):errors.append('<duplicate manifest path>')
  for name,digest in selected.items():
   original=src/name
   if original.is_symlink() or not original.is_file() or sha(original)!=digest:
    errors.append('<source mismatch> '+name);continue
   if (external_reason(original,name) is None)!=(name in included):errors.append('<source classification mismatch> '+name)
  for name in sorted(actual|set(expected)):
   q=out/name
   if name not in expected or not q.is_file() or q.is_symlink() or sha(q)!=expected.get(name):errors.append(name)
  print(json.dumps({'expected':len(expected),'actual':len(actual),'errors':errors},ensure_ascii=False));return 1 if errors else 0
 if a.output.exists() and any(a.output.iterdir()):raise SystemExit('output must be new and empty')
 a.output.mkdir(parents=True,exist_ok=True);included=[];external=[]
 for row in selection['files']:
  name=row['path']; rel=pathlib.PurePosixPath(name)
  if rel.is_absolute() or '..' in rel.parts:raise SystemExit('invalid selection path')
  original=src/name; expected=overlay.get(name,row['sha256'])
  if original.is_symlink() or not original.is_file() or sha(original)!=expected:raise SystemExit('source mismatch: '+name)
  reason=external_reason(original,name)
  item={'path':name,'sha256':expected,'bytes':original.stat().st_size}
  if reason:item['reason']=reason;external.append(item);continue
  target=out/name;target.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(original,target);included.append(item)
 manifest.write_text(json.dumps({'state':'SOURCE_ONLY_NOT_BUILDABLE','sourceSelectionSha256':sha(a.build/'CLIENT_SOURCE_SELECTION.json'),'frontendPinsSha256':sha(a.build/'FRONTEND_PINS.json'),'included':included,'external':external,'overlays':result['inputs']['overlay'],'carrierOriginalSha256':result['inputs']['carrierOriginalSha256'],'sodiumSha256':result['inputs']['sodiumSha256'],'note':'No dependency tree, binary assets, carrier, SDK, signing keys, generated outputs or cache included.'},indent=2,ensure_ascii=False)+'\n')
 print(json.dumps({'included':len(included),'external':len(external)},ensure_ascii=False));return 0
if __name__=='__main__':sys.exit(main())
