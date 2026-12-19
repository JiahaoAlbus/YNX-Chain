"""Offline main-process check. Only the pinned Electron distribution and this fixed
test application run. It cannot import Wallet, contact a service or create a window."""
import hashlib
import json
import os
import pathlib
import plistlib
import subprocess
import sys
import tempfile

ELECTRON = '89713813621bfcc60fdb8eaba13b6ca42ea859721f65273370228174146f546c'
NAME = 'YNX Wallet Device Lab'
PACKAGE = '0.6.11-testnet.19'
ENV = {'PATH':'/usr/bin:/bin', 'LC_ALL':'C', 'HOME':'/var/empty'}
POLICY = """
(version 1)
(allow default)
(deny network*)
(deny file-read* (subpath "/Users"))
(deny file-write* (require-all (require-not (subpath (param "ROOT"))) (require-not (literal "/dev/null"))))
(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc"))
"""
MAIN = """import {app,BrowserWindow} from 'electron';
import {join,dirname,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {writeSync,realpathSync} from 'node:fs';
const r=process.resourcesPath,a=app.getAppPath(),here=fileURLToPath(import.meta.url);
const user=app.getPath('userData'),target=join(app.getPath('appData'),app.getName());
const observed={
  packaged:app.isPackaged, electron:process.versions.electron, appName:app.getName(), version:app.getVersion(),
  appPath:a===join(r,'app')&&a===realpathSync.native(a),
  resources:r===join(dirname(process.execPath),'../Resources')&&r===realpathSync.native(r),
  target:here===join(r,'apps/wallet-desktop/src/main.mjs'),defaultApp:!!process.defaultApp,
  userDataName:basename(user)===app.getName(), automaticProfile:user===target,
  separateProfile:user!==join(app.getPath('appData'),'YNX Wallet'),
  noWindow:BrowserWindow.getAllWindows().length===0};
writeSync(1,JSON.stringify(observed)+'\\n');
process.exit(0);
"""

def check(ok, reason):
    if not ok:
        raise RuntimeError(reason)

def invoke(args, cwd):
    return subprocess.run(args, cwd=cwd, stdin=subprocess.DEVNULL, env=ENV,
                          check=True, capture_output=True, timeout=60).stdout

def main(source, parent):
    source, parent = pathlib.Path(source), pathlib.Path(parent)
    check(os.getuid()>0 and os.getuid()==os.geteuid(), 'ENTRY_TEST_UID')
    check(parent==parent.resolve(strict=True) and parent.parent==pathlib.Path('/private/tmp')
          and parent.stat().st_uid==os.getuid() and parent.stat().st_mode & 0o7777 == 0o700, 'ENTRY_TEST_PARENT')
    os.umask(0o077)
    root=pathlib.Path(tempfile.mkdtemp(dir=parent,prefix='electron-'))
    archive=root/'input.zip'
    with archive.open('xb') as f:
        f.write(source.read_bytes())
    check(hashlib.sha256(archive.read_bytes()).hexdigest()==ELECTRON, 'ENTRY_ARCHIVE')
    invoke(['/usr/bin/ditto','-x','-k',archive,root],root)
    app=root/(NAME+'.app')
    (root/'Electron.app').rename(app)
    contents=app/'Contents'
    executable=contents/'MacOS'/NAME
    (contents/'MacOS/Electron').rename(executable)
    info=contents/'Info.plist'
    doc=plistlib.loads(info.read_bytes())
    check(doc['CFBundleShortVersionString']=='42.10.0' and doc['CFBundleIdentifier']=='com.github.Electron',
          'ENTRY_DISTRIBUTION')
    doc.update(CFBundleExecutable=NAME,CFBundleIdentifier='com.ynxweb4.wallet.layoutobservation',
               CFBundleDisplayName=NAME, CFBundleName=NAME, CFBundleShortVersionString='0.6.11',
               CFBundleVersion=PACKAGE.rsplit('.',1)[1], LSUIElement=True, LSBackgroundOnly=True)
    info.write_bytes(plistlib.dumps(doc))
    resources=contents/'Resources'
    (resources/'default_app.asar').rename(root/'pristine-default_app.asar')
    entry, target = resources/'app', resources/'apps/wallet-desktop/src'
    entry.mkdir()
    target.mkdir(parents=True)
    metadata={'name':'ynx-wallet-device-lab','productName':NAME,'main':'main.mjs',
              'private':True,'type':'module','version':PACKAGE}
    (entry/'package.json').write_text(json.dumps(metadata))
    boot=pathlib.Path(__file__).with_name('bootstrap.mjs').read_bytes()
    check(hashlib.sha256(boot).hexdigest()=='dd54897af4038a6832bf03384b33b1fc1cfc9bf5fe4a1da3055a76fc10cf0c54', 'ENTRY_SOURCE')
    check(boot.count(b'__WALLET_DEVICE_LAB_VERSION__') == 1, 'ENTRY_VERSION')
    (entry/'main.mjs').write_bytes(boot.replace(b'__WALLET_DEVICE_LAB_VERSION__', PACKAGE.encode('ascii')))
    (target/'main.mjs').write_text(MAIN)
    home,tmp=root/'Home',root/'Temp'
    home.mkdir()
    tmp.mkdir()
    env=dict(ENV,HOME=str(home),CFFIXED_USER_HOME=str(home),TMPDIR=str(tmp)+'/')
    args=['/usr/bin/sandbox-exec','-D','ROOT='+str(root),'-p',POLICY,executable,
          '--disable-background-networking','--disable-component-update','--disable-default-apps',
          '--noerrdialogs','--enable-logging=stderr','--disable-sync','--disable-breakpad','--disable-gpu','--host-resolver-rules=MAP * ~NOTFOUND']
    print(root.name,flush=True)
    with (root/'stdout').open('xb') as out,(root/'stderr').open('xb') as err:
        result=subprocess.run(args,cwd=root,env=env,stdin=subprocess.DEVNULL,stdout=out,stderr=err,timeout=12)
    print(json.dumps({'dir':root.name,'returncode':result.returncode,'stderrBytes':(root/'stderr').stat().st_size}))
    check(result.returncode==0, 'ENTRY_PROBE_PROCESS')
    observed=json.loads((root/'stdout').read_bytes())
    print(json.dumps(observed))
    check(observed==dict(packaged=True,electron='42.10.0',appName=NAME,version=PACKAGE,appPath=True,
          resources=True,target=True,defaultApp=False,userDataName=True,automaticProfile=True,
          separateProfile=True,noWindow=True), 'ENTRY_PROBE_CONTRACT')

    invalid=dict(env,YNX_WALLET_PROFILE_PATH=str(root/'wrong-profile'))
    with (root/'refusal-out').open('xb') as out,(root/'refusal-error').open('xb') as err:
        refused=subprocess.run(args,cwd=root,env=invalid,stdin=subprocess.DEVNULL,stdout=out,stderr=err,timeout=12)
    check(refused.returncode==78 and not (root/'refusal-out').read_bytes() and
          b'WALLET_DEVICE_LAB_ENTRY_UNAVAILABLE' in (root/'refusal-error').read_bytes(), 'ENTRY_OVERRIDE')
    print('An explicit profile override was rejected before importing the inert target.')

if __name__=='__main__':
    main(*sys.argv[1:])
