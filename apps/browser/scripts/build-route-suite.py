#!/usr/bin/env python3
"""Original signing owner only. Bind a reviewed compile to an installer containing the
signed app, signed filter companion and pinned launchd service. Never installs,
activates, provisions keys, issues evidence or submits to Apple.
"""
import argparse
import json
import os
from pathlib import Path
import plistlib
import re
import runpy
import stat
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
delivery = runpy.run_path(str(HERE.parent / 'privacy-routing/approval-service/verify-delivery.py'))
stage = delivery['stage']
signer = runpy.run_path(str(HERE / 'package-macos-reviewed.py'))
APP, HOST = signer['STANDARD_APP'], signer['FILTER_HOST']
snapshot, digest = stage['snapshot'], stage['digest']
SCHEMA = 'YNX_APPROVED_SOURCE_COMPILE_1'


def read(path, pin):
    raw, _ = snapshot(path, pin, limit=16*1024*1024)
    return json.loads(raw, object_pairs_hook=stage['unique_fields'])


def write(path, obj):
    raw = (json.dumps(obj, sort_keys=True, indent=2) + '\n').encode()
    with path.open('xb') as stream:
        stream.write(raw)
    print(path.name, digest(raw))


def check_source(args, *, built):
    d = args.stage_directory
    stage['run'](argparse.Namespace(action='verify', output_directory=d, stage_sha256=args.stage_sha256,
                                    after_build=built))
    s = read(d/'stage.json', args.stage_sha256)
    b = read(d/'binding.json', s['bindingSHA256'])
    if (b.get('identifier') != delivery['IDENTIFIER'] or b.get('teamID') != s['teamID']
            or b.get('generatedSourceSHA256') != s['files'][str(stage['SOURCE'])]['sha256']
            or b.get('approvalPublicKeySHA256') == s['issuerReviewPublicKeySHA256']
            or not re.fullmatch('[1-9][0-9]{0,3}', str(s['buildNumber']))):
        raise ValueError('Invalid reviewed issuer, version or independent review key')
    source = d/'source'/stage['SOURCE']
    if stage['review']['EMPTY'] in source.read_bytes():
        raise ValueError('The default unbound approval table cannot be released')
    if 'backendSelection' in s:
        resources = s['backendSelection']['resources']
        if not resources or not resources.keys() <= {'tor','nym'}:
            raise ValueError('Invalid backend selection')
        for mode, files in resources.items():
            parent = d / ('tor-resources' if mode == 'tor' else 'resources')
            if parent.is_symlink() or not parent.is_dir() or 'manifest.json' not in files:
                raise ValueError('Missing selected backend')
            executables = {'arti', 'lyrebird'} if mode == 'tor' else {'nym-socks5-client'}
            stage['check_stage'](parent, {name: dict(sha256=pin, executable=name in executables)
                                          for name, pin in files.items()})
    return s, b


def selected_stage(s, selection, parent_sha, modes):
    # Nothing except the normal intake's generated supply contracts may change.
    # In particular the approved peer, version and Swift entry points stay bound.
    if (not modes or not modes <= {'tor','nym'} or 'backendSelection' in s
            or selection['schema'] != 'YNX_NYM_NORMAL_BUILD_SELECTION_V1'
            or selection['status'] != 'READY_FOR_ORIGINAL_NORMAL_BUILD_NOT_BUILT'
            or selection['baseManifest']['sha256'] != parent_sha
            or sorted(selection['selectedModes']) != sorted(modes)
            or selection['currentSignatureVerified'] is not True
            or selection['normalSupplyReadback'] is not True
            or selection['normalSourceContractReadback'] is not True
            or selection['productionEligibility'] is not False):
        raise ValueError('Selection does not belong to the approved release stage')
    resources, receipts, allowed = {}, {}, set()
    new_paths = set()
    if 'tor' in modes:
        meta = selection['torSelection']
        if meta['teamIdentifier'] != s['teamID'] or meta['receiptSHA256'] != selection['torReceipt']['sha256']:
            raise ValueError('Tor and issuer must have the same team and approved receipt')
        resources['tor'] = meta['resourcesSHA256']
        receipts['tor'] = meta['receiptSHA256']
        allowed.update('apps/browser/native/Sources/YNXBrowserNative/' + path for path in
                       ('BundledTorBackend.swift', 'PrivacyTorPlatform.swift', 'TorProtectedRouteProvider.swift'))
        allowed.add('apps/browser/privacy-routing/tor/tests/bundled-tor-build-contract.json')
    if 'nym' in modes:
        if selection['formalAssembly']['requiredApplicationTeam'] != s['teamID']:
            raise ValueError('Nym and issuer must have the same team')
        resources['nym'] = selection['resourcesSHA256']
        receipts['nym'] = selection['intakeReceipt']['sha256']
        allowed.update(('apps/browser/native/Sources/YNXBrowserCore/BundledNymBuildPins.swift',
                        'apps/browser/privacy-routing/nym/bundled-supply-manifest.json',
                        'apps/browser/privacy-routing/nym/bundled-supply-schema.json'))
        patch = 'apps/browser/privacy-routing/nym/successor.patch'
        if selection['fileSHA256'][patch] != resources['nym']['successor.patch']:
            raise ValueError('Nym source patch differs from the selected runtime')
        new_paths.add(patch)
    pins = selection['fileSHA256']
    if (not allowed <= s['files'].keys() or set(pins) != set(s['files']) | new_paths
            or any(pins[k] != entry['sha256'] for k,entry in s['files'].items() if k not in allowed | new_paths)):
        raise ValueError('Unsigned change outside the selected backend contract')
    files = {k:dict(sha256=pin, executable=s['files'].get(k,{}).get('executable', False))
             for k,pin in pins.items()}
    return dict(s, files=files, backendSelection=dict(parentStageSHA256=parent_sha, receipts=receipts,
                                                      resources=resources))


def select_inputs(args, dest, temp):
    s, b = check_source(args, built=False)
    modes = set()
    for name, root, pin in [('tor',args.tor_candidate,args.tor_receipt_sha256),
                            ('nym',args.signed_intake,args.intake_receipt_sha256)]:
        if root is None and pin is None:
            continue
        if root is None or not pin or root.resolve(strict=True) != root or not re.fullmatch('[0-9a-f]{64}',pin):
            raise ValueError('Supply a canonical backend path with its approved receipt digest')
        modes.add(name)
    if not modes or 'backendSelection' in s:
        raise ValueError('Select signed backends once from the original approved stage')
    d = args.stage_directory
    intake = stage['ROOT'] / 'privacy-routing/nym/prepare_normal_build.py'
    tool = d/'source'/intake
    loader = runpy.run_path(str(tool))
    work = temp/'selected'
    work.mkdir(mode=0o700)
    result = loader['prepare'](d/'stage.json', args.stage_sha256, args.signed_intake, args.intake_receipt_sha256,
            work, tor_candidate=args.tor_candidate, tor_receipt_pin=args.tor_receipt_sha256, reviewed_stage=s)
    selection = read(work/'BUILD-SELECTION.json', result['selection']['sha256'])
    updated = selected_stage(s, selection, args.stage_sha256, modes)
    if (s,b) != check_source(args, built=False):
        raise ValueError('Original stage changed during signed backend selection')
    dest.mkdir(mode=0o700)
    for name in ['source'] + [('tor-resources' if m == 'tor' else 'resources') for m in sorted(modes)]:
        (work/name).rename(dest/name)
    with (dest/'binding.json').open('xb') as file:
        snapshot(d/'binding.json',s['bindingSHA256'],destination=file,limit=65536)
    write(dest/'stage.json', updated)
    check_source(argparse.Namespace(stage_directory=dest,stage_sha256=digest((dest/'stage.json').read_bytes())),
                 built=False)


def compile_inputs(args, dest):
    s, b = check_source(args, built=False)
    source = args.stage_directory/'source'/stage['ROOT']
    subprocess.run(['/bin/bash', str(source/'scripts/build-macos-app.sh'), '--prepare-reviewed-inputs',
                    str(dest)], check=True, cwd=source, env=dict(os.environ, PYTHONDONTWRITEBYTECODE='1'))
    if (s, b) != check_source(args, built=True):
        raise ValueError('Approval inputs changed during compilation')
    browser = signer['file_sha256'](dest/'inputs/YNXBrowserNative')
    gate = signer['file_sha256'](dest/'inputs/YNXBackendStartGate')
    signer['verify_build_inputs'](dest, browser, gate)
    write(dest/'compile.json', dict(schema=SCHEMA, stageSHA256=args.stage_sha256, issuerSHA256=b['issuerSHA256'],
          teamID=s['teamID'], buildNumber=s['buildNumber'], sourceCommit=s['sourceCommit'],
          browserSHA256=browser, gateSHA256=gate))


def check_pair(s, b, stage_pin, compiled, signed):
    if (compiled.get('schema') != SCHEMA or compiled['stageSHA256'] != stage_pin
            or compiled['teamID'] != s['teamID'] or compiled['buildNumber'] != s['buildNumber']
            or compiled['sourceCommit'] != s['sourceCommit'] or compiled['issuerSHA256'] != b['issuerSHA256']
            or signed.get('schema') != 'YNX_NATIVE_DEVELOPER_ID_CANDIDATE_V1'
            or signed.get('signing') != 'Developer ID Application'
            or signed.get('reviewedTeamIdentifier') != s['teamID']
            or signed.get('inputExecutableSHA256') != compiled['browserSHA256']
            or signed.get('inputStartGateSHA256') != compiled['gateSHA256']
            or signed['distributionArchive']['file'] != signer['ROUTED_ARCHIVE']):
        raise ValueError('The candidate, original build and reviewed issuer must belong to the same release')
    modes = signer['require_distribution_roles'](signed, routed=True)
    if modes != set(signed['bundledBackends']) or not signed.get('routeFilterSetup'):
        raise ValueError('Every offered route needs a bundled backend and the verified filter setup')
    if 'nym' in modes and not signed.get('nymProofResourceConfiguration'):
        raise ValueError('Nym requires the reviewed HTTPS proof origin and body digest')
    if 'backendSelection' in s:
        packaged = {mode:signed['bundledBackends'][mode]['filesSHA256'] for mode in modes}
        if packaged != s['backendSelection']['resources']:
            raise ValueError('Signed application uses different backend bytes than its compilation stage')
    return sorted(modes)


def check_build(app, host, number):
    for item in (app, host, host/signer['EMBEDDED_PROVIDER']):
        data = plistlib.loads((item/'Contents/Info.plist').read_bytes())
        if data.get('CFBundleVersion') != str(number):
            raise ValueError('Browser, host and filter provider require identical build numbers')


def stage_service(root, team, executable, expected):
    job, contents = delivery['launchd_job'](team)
    job = root/job.relative_to('/')
    program = root/delivery['EXECUTABLE'].relative_to('/')
    for item in (job, program):
        item.parent.mkdir(mode=0o755, parents=True)
    with program.open('xb') as stream:
        _, stamp = snapshot(executable, expected, limit=128*1024*1024, destination=stream)
    if stamp[2] & 0o6022 or not stamp[2] & 0o111:
        raise ValueError('Unsafe original issuer file mode')
    with job.open('xb') as stream:
        stream.write(contents)
    program.chmod(0o755)
    job.chmod(0o644)


def normalize_payload(root):
    # The private signing staging area uses mode 0700. Do not install inaccessible
    # root-only app bundles. Work only on a verified, isolated copy.
    for directory, dirs, files in os.walk(root, followlinks=False):
        for name in dirs + files:
            path = Path(directory)/name
            st = path.lstat()
            if not (stat.S_ISDIR(st.st_mode) or (stat.S_ISREG(st.st_mode) and st.st_nlink == 1)):
                raise ValueError('Special file or link in payload')
            path.chmod(0o755 if stat.S_ISDIR(st.st_mode) or st.st_mode & 0o111 else 0o644)


def check_measurement_binding(host, stage_record, binding):
    provider = host / signer['EMBEDDED_PROVIDER'] / 'Contents/Info.plist'
    pins = plistlib.loads(provider.read_bytes()).get('YNXNetworkMeasurementPins')
    if not isinstance(pins, dict) or set(pins) != {'review', 'decision', 'service'}:
        raise ValueError('A routed installer requires provisioned provider measurement keys')
    if (not isinstance(pins['service'], str) or not re.fullmatch('[a-f0-9]{40}', pins['service'])
            or pins['service'] != binding['codeDirectoryHash']):
        raise ValueError('Provider requires the same signed approval service as the browser')
    for name, expected in [('review', stage_record['issuerReviewPublicKeySHA256']),
                           ('decision', binding['approvalPublicKeySHA256'])]:
        if (type(pins[name]) is not bytes or len(pins[name]) != 32
                or digest(pins[name]) != expected or pins['review'] == pins['decision']):
            raise ValueError('Filter keys do not match the independent review and approval identities')


def verify_payload(root, args, signed, s):
    app = root/'Applications'/APP
    check_build(app, app.parent/HOST, s['buildNumber'])
    check_measurement_binding(app.parent/HOST, s, read(args.stage_directory/'binding.json', s['bindingSHA256']))
    info = signer['verify_browser_app'](app, signed, routed=True)
    signer['verify_routed_pair'](app, info, signed)
    return delivery['verify'](args.stage_directory, args.stage_sha256, root)


def installer(args, dest, temp):
    s, b = check_source(args, built=True)
    compiled = read(args.compile_receipt, args.compile_sha256)
    signed = read(args.candidate_directory/'YNX Browser.package.json', args.receipt_sha256)
    modes = check_pair(s, b, args.stage_sha256, compiled, signed)
    if not re.fullmatch('[a-fA-F0-9]{40}', args.installer_identity_sha1):
        raise ValueError('Select the exact Developer ID Installer certificate fingerprint')
    ids = subprocess.check_output(['/usr/bin/security', 'find-identity', '-v', '-p', 'basic'], text=True)
    name = r'"Developer ID Installer: [^"\n]+ \(' + s['teamID'] + r'\)"'
    if not re.search(r'(?im)^\s*\d+\)\s+' + args.installer_identity_sha1 + r'\s+' + name + r'\s*$', ids):
        raise ValueError('No matching Developer ID Installer identity for this team')
    root = temp/'payload'
    root.mkdir()
    archive = temp/'signed.zip'
    with archive.open('xb') as stream:
        snapshot(args.candidate_directory/signer['ROUTED_ARCHIVE'], signed['distributionArchive']['sha256'],
                 destination=stream)
    signer['unpack_app_archive'](archive, root/'Applications', (APP, HOST))
    stage_service(root, s['teamID'], args.issuer_executable, b['issuerSHA256'])
    normalize_payload(root)
    result = verify_payload(root, args, signed, s)
    # Explicit install locations, no relocation to existing QA copies. No scripts,
    # startup overrides, private keys, credentials or signed grants in the payload.
    components = temp/'components.plist'
    components.write_bytes(plistlib.dumps([
        dict(RootRelativeBundlePath='Applications/'+name, BundleIsRelocatable=False,
             BundleIsVersionChecked=True, BundleHasStrictIdentifier=True, BundleOverwriteAction='upgrade')
        for name in (APP, HOST)]))
    dest.mkdir(mode=0o700)
    pkg = dest/'YNX-Browser-Routed.pkg'
    subprocess.run(['/usr/bin/pkgbuild', '--root', str(root), '--ownership', 'recommended',
                    '--install-location', '/', '--component-plist', str(components),
                    '--identifier', 'com.ynxweb4.browser.routed.installer', '--version', str(s['buildNumber']),
                    '--sign', args.installer_identity_sha1, '--timestamp', str(pkg)], check=True, timeout=300)
    subprocess.run(['/usr/sbin/pkgutil', '--check-signature', str(pkg)], check=True, timeout=60)
    expanded = temp/'unpacked'
    subprocess.run(['/usr/sbin/pkgutil', '--expand-full', str(pkg), str(expanded)], check=True, timeout=180)
    if verify_payload(expanded/'Payload', args, signed, s) != result:
        raise ValueError('Installer roundtrip changed the approved service')
    write(dest/'installer.json', dict(result, installerSHA256=signer['file_sha256'](pkg),
          routes=modes, compileSHA256=args.compile_sha256, candidateReceiptSHA256=args.receipt_sha256,
          providerSHA256=signed['normalRouteFilterProviderBinding']['providerExecutableSHA256'],
          installed=False, notarized=False, activated=False, privacyApproved=False))


def main():
    p = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    actions = p.add_subparsers(dest='action', required=True)
    select = actions.add_parser('select', help='Apply signed client receipts to a fresh issuer-bound source stage')
    select.add_argument('--tor-candidate',type=Path)
    select.add_argument('--tor-receipt-sha256')
    select.add_argument('--signed-intake',type=Path)
    select.add_argument('--intake-receipt-sha256')
    build = actions.add_parser('compile')
    pkg = actions.add_parser('installer')
    for action in (select, build, pkg):
        action.add_argument('--stage-directory', type=Path, required=True)
        action.add_argument('--stage-sha256', required=True)
        action.add_argument('--output-directory', type=Path, required=True)
    for opt in ('compile-receipt', 'candidate-directory', 'issuer-executable'):
        pkg.add_argument('--'+opt, type=Path, required=True)
    for opt in ('compile-sha256', 'receipt-sha256', 'installer-identity-sha1'):
        pkg.add_argument('--'+opt, required=True)
    args = p.parse_args()
    output = args.output_directory
    if (not output.is_absolute() or output.parent.resolve(strict=True) != output.parent or output.exists()
            or output.is_symlink() or args.stage_directory.resolve(strict=True) != args.stage_directory
            or args.stage_directory in output.parents):
        raise ValueError('Use a fresh absolute output directory outside the canonical release stage')
    with tempfile.TemporaryDirectory(dir=output.parent, prefix='.route-suite-') as directory:
        temp = Path(directory)
        dest = temp/'result'
        if args.action == 'select':
            select_inputs(args, dest, temp)
        elif args.action == 'compile':
            compile_inputs(args, dest)
        else:
            installer(args, dest, temp)
        signer['publish_fresh_directory'](dest, output)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError, plistlib.InvalidFileException) as e:
        raise SystemExit(f'Route suite halted: {e}')
