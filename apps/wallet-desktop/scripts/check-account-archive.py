from pathlib import Path
import os,hashlib,json,zipfile,plistlib
app=Path(os.environ['INSTALL'])
[file]=Path('.').glob('*.zip')
with zipfile.ZipFile(file) as z:
  names=set()
  meta=0
  for entry in z.infolist():
    if entry.is_dir():continue
    file=entry.filename.split('/',1)[1]
    assert '..' not in Path(file).parts and file not in names
    if Path(file).name.startswith('._'):
      assert z.read(entry).startswith(bytes.fromhex('00051607')), file
      meta+=1
      continue
    assert file.startswith('Contents/')
    names.add(file)
    f=app/file
    if f.is_symlink():assert os.readlink(f).encode()==z.read(entry)
    else:assert f.read_bytes()==z.read(entry),file
  appfiles={f.relative_to(app).as_posix() for f in app.rglob('*') if f.is_file() or f.is_symlink()}
  assert names==appfiles, (len(names),len(appfiles),list(names^appfiles)[:3])
  print(len(names),'entries matched',meta,'AppleDouble metadata')
  info=plistlib.loads((app/'Contents'/'Info.plist').read_bytes())
  assert info['CFBundleIdentifier']=='com.ynxweb4.wallet.accountqa'
  Path('evidence/package-check.json').write_text(json.dumps(dict(filesAndLinks=len(names),appleDoubleMetadataEntriesExcluded=meta,bytesAndLinkTargetsMatched=True,archiveSHA256=hashlib.sha256(Path(z.filename).read_bytes()).hexdigest(),signed=False,version=info["CFBundleShortVersionString"],build=int(info["CFBundleVersion"]),productionAdmission=False),indent=2)+'\n')
