#!/usr/bin/env python3
"""Freeze exact Build64 plus owner-approved Build65 route fixes; never run a build."""
import argparse
import hashlib
import json
import plistlib
import shutil
import stat
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PARENT = ROOT.parent / 'browser-build64-preparation-20261206.qs_v_8hv'
MANIFEST = 'bd174a0812533c09dbb7d21701614899244687a3e40583690c947b5bf06603d6'
QUEUE = '711cb369e9c411334429777ebdc56bea92c6f9ccfcd089d05ed6e2de4a92ae12'
GUARD = 'aa7cb6f34347ebb5df48cd333fbee69d2089765c2b6d61f50b3cb04b1bad609d'
REQUIRED = {'apps/browser/native/Sources/YNXBrowserNative/' + name for name in (
    'TorProtectedRouteProvider.swift', 'BrowserRouteProtection.swift', 'NymProtectedRouteProvider.swift')}


def is_test_leaf(name):
    path = Path(name)
    return name.startswith('apps/browser/') and any(part in {'Tests', 'tests', 'test'} for part in path.parts)


INFO = 'apps/browser/native/AppBundle/Info.plist'


def digest(raw): return hashlib.sha256(raw).hexdigest()


def checked(path, expected):
    if path.is_symlink() or not path.is_file(): raise ValueError('Not a regular input: '+str(path))
    raw = path.read_bytes()
    if digest(raw) != expected: raise ValueError('Input changed: '+str(path))
    return raw


def write(name, value):
    raw = (json.dumps(value, indent=2, ensure_ascii=False)+'\n').encode()
    with (ROOT/name).open('xb') as stream: stream.write(raw)
    return digest(raw)


def relocate(value):
    if isinstance(value, dict): return {k:relocate(v) for k,v in value.items()}
    if isinstance(value, list): return [relocate(v) for v in value]
    return value.replace(str(PARENT), str(ROOT)) if isinstance(value, str) else value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--approval', required=True, type=Path)
    parser.add_argument('--approval-sha256', required=True)
    args = parser.parse_args()
    APPROVAL = args.approval.resolve()
    APPROVAL_SHA = args.approval_sha256
    if (ROOT/'SOURCE-INPUTS.json').exists() or (ROOT/'source').exists(): raise ValueError('Already frozen or partial output; do not overwrite')
    approval = json.loads(checked(APPROVAL, APPROVAL_SHA))
    manifest = json.loads(checked(PARENT/'SOURCE-INPUTS.json', MANIFEST))
    queue = json.loads(checked(PARENT/'ORIGINAL-BUILD-QUEUE-INPUT.json', QUEUE))
    guardian = checked(PARENT/'build-exact-candidate.py', GUARD).decode()
    if approval['build'] != 65 or approval['parentBuild'] != 64 or approval['parentManifestSHA256'] != MANIFEST:
        raise ValueError('Owner approval cohort mismatch')
    entries = approval['leaves']
    names = {entry['path'] for entry in entries}
    if len(names) != len(entries) or not REQUIRED.issubset(names):
        raise ValueError('All three owner-approved production leaves must be pinned exactly once')
    if any(name not in REQUIRED and not is_test_leaf(name) for name in names):
        raise ValueError('Only the three approved production leaves and existing relevant tests may change')
    if any(name not in manifest['fileSHA256'] for name in names):
        raise ValueError('New tests must remain independent evidence, outside the 593-file release source')
    if manifest['candidateBuild'] != '64' or len(manifest['fileSHA256']) != 593 or queue['build'] != manifest['build']:
        raise ValueError('Unexpected parent cohort')
    pins = dict(manifest['fileSHA256']); approved = Path(approval['approvedSourceRoot'])
    if approved != ROOT/'approved-source' or approved.is_symlink(): raise ValueError('Unexpected approval source root')
    staging = {}; leaves = []
    for entry in entries:
        name = entry['path']
        if pins.get(name) != entry['beforeSHA256']: raise ValueError('Approved predecessor mismatch: '+name)
        checked(PARENT/'source'/name, entry['beforeSHA256'])
        data = checked(approved/name, entry['afterSHA256'])
        if entry['beforeSHA256'] == entry['afterSHA256']: raise ValueError('Unchanged approved leaf')
        staging[name] = data; leaves.append(dict(entry, bytes=len(data)))
    raw_info = checked(PARENT/'source'/INFO, pins[INFO]); info = plistlib.loads(raw_info)
    if (info['CFBundleVersion'], info['CFBundleShortVersionString']) != ('64','0.4.3'): raise ValueError('Unexpected parent Info version')
    before_info = dict(info); info['CFBundleVersion'] = '65'; new_info = plistlib.dumps(info)
    if plistlib.loads(new_info) != {**before_info,'CFBundleVersion':'65'}: raise ValueError('Info changed beyond version')
    staging[INFO] = new_info
    # No other file may enter from the live worktree or an unrelated build.
    source = ROOT/'source'; source.mkdir(mode=0o700)
    for name,pin in pins.items():
        before = PARENT/'source'/name; checked(before,pin)
        target = source/name; target.parent.mkdir(parents=True,exist_ok=True)
        if name not in staging: shutil.copy2(before,target); checked(target,pin)
    for name,data in staging.items():
        target = source/name; target.write_bytes(data)
        target.chmod(stat.S_IMODE((PARENT/'source'/name).stat().st_mode)); pins[name] = digest(data)
    if len(pins) != 593 or {str(p.relative_to(source)) for p in source.rglob('*') if p.is_file()} != set(pins): raise ValueError('Source membership changed')
    if any(p.is_symlink() for p in source.rglob('*')): raise ValueError('Symlink in source')
    for name,pin in pins.items(): checked(source/name,pin)
    # Clone exactly the existing normal build, including its reviewed 9cf032
    # Nym supply. A backend QA bfcf result is not a supply substitution permit.
    build = relocate(queue['build']); queue['build'] = build
    for mode,option in [('tor','--tor-supply'),('nym','--nym-supply')]:
        supply = Path(build['argv'][build['argv'].index(option)+1])
        for name,pin in build['expectedBundledBackends'][mode].items():
            if Path(name).is_absolute() or '..' in Path(name).parts: raise ValueError('Unsafe retained resource path')
            checked(supply/name,pin)
    if 'bundled-runtime-9cf032' not in build['argv'][build['argv'].index('--nym-supply')+1]: raise ValueError('Normal Nym cohort changed')
    evidence = approval.get('evidence', {})
    for name, pin in evidence.items():
        checked(Path(name), pin)
    owner_sha = write('OWNER-LEAVES.json',leaves)
    write('APPROVED.json',approval)
    manifest.update(candidateBuild='65', parent=str(PARENT/'SOURCE-INPUTS.json'),parentSHA256=MANIFEST,
        fileSHA256=pins,sourceDelta={n:pins[n] for n in staging},build=build,
        createdUTC=datetime.now(timezone.utc).isoformat(),ownerFreeze={'path':str(ROOT/'OWNER-LEAVES.json'),'sha256':owner_sha},
        acceptedOwnerApproval={'path':str(APPROVAL),'sha256':APPROVAL_SHA})
    manifest['acceptedComponentEvidence'] = {**manifest.get('acceptedComponentEvidence', {}), **evidence}
    manifest['normalBuildEntrySHA256'] = pins['apps/browser/scripts/build-macos-app.sh']
    manifest['currentCompiledBindings'] = {n:pins[n] for n in sorted(manifest['currentCompiledBindings'])}
    manifest['offBundleNE']['sourcePins'] = {n:pins[n] for n in sorted(manifest['offBundleNE']['sourcePins'])}
    mh = write('SOURCE-INPUTS.json',manifest); queue['sourceManifestSHA256'] = mh
    qh = write('ORIGINAL-BUILD-QUEUE-INPUT.json',queue)
    substitutions = [(MANIFEST,mh),(QUEUE,qh),("!= '64'","!= '65'")]
    for old,new in substitutions:
        if guardian.count(old) != 1: raise ValueError('Guardian substitution mismatch')
        guardian = guardian.replace(old,new)
    (ROOT/'build-exact-candidate.py').write_text(guardian)
    sampler = checked(PARENT/'browser-owned-process-sample.py','a04c13119ba8c1b703d11300eccd046fb5c4b87718b9c7cbd84f2926bfb17ac2')
    (ROOT/'browser-owned-process-sample.py').write_bytes(sampler)
    # These remain reference-only dependency/replay records; no new source ZIP.
    for name in ['EXTRA-SOURCE-DEPS.json','SOURCE-REPLAY-LIMITATIONS.json']:
        shutil.copy2(PARENT/name,ROOT/name)
    write('FREEZE-RESULT.json',{'status':'FROZEN_NOT_BUILT','parentManifestSHA256':MANIFEST,'approvedSHA256':APPROVAL_SHA,
        'sourceManifestSHA256':mh,'queueSHA256':qh,'files':593,'acceptedLeaves':len(leaves),'versionOnlyExtra':INFO,
        'guardianSHA256':digest(guardian.encode()),'guardChangedOnlyPinsAndVersion':True,'noWorktreeWrites':True})
    print(json.dumps({'status':'FROZEN_NOT_BUILT','sourceManifestSHA256':mh,'queueSHA256':qh,'files':593,'changed':len(staging)}))


if __name__ == '__main__': main()
