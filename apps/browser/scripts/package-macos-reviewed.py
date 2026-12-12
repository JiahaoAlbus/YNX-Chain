#!/usr/bin/python3
"""Build Developer ID candidates and verify notarized Browser distribution archives."""
import argparse
import ctypes
import datetime
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import runpy
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import zipfile
import uuid

from privacy_backend_supply import EXECUTABLES, RESOURCE_PATHS, _tor_build_contract
from nym_build_pins import read_contract

packager = runpy.run_path(str(Path(__file__).with_name('package-macos-native.py')))
DEVELOPER_ID = ('anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] '
                'and certificate leaf[field.1.2.840.113635.100.6.1.13]')
GATE_ID = 'com.ynxweb4.browser.route-start-gate'
FILTER_HOST = 'YNX Route Filter Host.app'
FILTER_HOST_ID = 'com.ynxweb4.browser.routefilter.host'
FILTER_PROVIDER_ID = 'com.ynxweb4.browser.routefilter.provider'
EMBEDDED_PROVIDER = Path('Contents/Library/SystemExtensions') / (FILTER_PROVIDER_ID + '.systemextension')


def file_sha256(path):
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1048576), b''):
            digest.update(chunk)
    return digest.hexdigest()


def verify_companion(host, team, provider_pin):
    if host.resolve(strict=True) != host or not host.is_dir() or host.suffix != '.app':
        raise ValueError('Expected the original signed filter host at a real bundle path')
    verifier = runpy.run_path(str(Path(__file__).resolve().parents[1]
                                  / 'privacy-routing/leak-tests/platform-probe/macos-filter/reviewed_signing.py'))
    try:
        host_info = verifier['read_regular'](host / 'Contents/Info.plist')
        review = verifier['verify_packaged_host'](host, team, provider_pin)
        for bundle, identifier in ((host, FILTER_HOST_ID), (host / EMBEDDED_PROVIDER, FILTER_PROVIDER_ID)):
            verify_distribution_code(bundle, DEVELOPER_ID + f' and certificate leaf[subject.OU] = "{team}"'
                                     + f' and identifier "{identifier}"')
        if verifier['read_regular'](host / 'Contents/Info.plist') != host_info:
            raise ValueError('Filter host Info changed during companion verification')
    except verifier['Refused'] as error:
        raise ValueError(f'Signed filter host refused: {error}') from error
    version = plistlib.loads(host_info).get('YNXRouteFilterSetupVersion')
    # A bool is an int subclass in Python, but is not the signed command ABI.
    return {**review, 'routeFilterSetupVersion': version if type(version) is int else None,
            'routeFilterSetupSupported': type(version) is int and version == 1}


def archive_installable_apps(staging, archive, *, include_filter):
    names = {'YNX Browser.app', FILTER_HOST} if include_filter else {'YNX Browser.app'}
    if {item.name for item in staging.iterdir()} != names:
        raise ValueError('Unexpected application or file in the distribution archive staging directory')
    if archive.exists() or archive.is_symlink():
        raise ValueError('The distribution archive destination must be fresh')
    subprocess.run(['/usr/bin/ditto', '-c', '-k', '--sequesterRsrc', str(staging), str(archive)],
                   check=True, timeout=300)
    subprocess.run(['/usr/bin/unzip', '-tq', str(archive)], check=True, timeout=120)
    return {'file': archive.name, 'sha256': file_sha256(archive), 'bytes': archive.stat().st_size}


def export_build_inputs(browser, gate, directory):
    """Retain the two binaries from one normal build before the temporary gate is removed."""
    files = {'YNXBrowserNative': browser, 'YNXBackendStartGate': gate}
    for source in files.values():
        if source.is_symlink() or not source.is_file() or not os.access(source, os.X_OK):
            raise ValueError('Expected an executable from the normal build')
    output = directory.absolute()
    if output.resolve() != output or not output.parent.is_dir():
        raise ValueError('Expected a fresh path under a real output directory')
    output.mkdir(mode=0o700)
    try:
        with tempfile.TemporaryDirectory(dir=output, prefix='.export-') as temp:
            staging = Path(temp) / 'inputs'
            staging.mkdir(mode=0o700)
            pins = {}
            for name, source in files.items():
                target = staging / name
                shutil.copyfile(source, target)
                target.chmod(0o700)
                pins[name] = hashlib.sha256(target.read_bytes()).hexdigest()
                if pins[name] != hashlib.sha256(source.read_bytes()).hexdigest():
                    raise ValueError(f'Build input changed while exporting {name}')
            (staging / 'SHA256SUMS').write_text(''.join(f'{pin}  {name}\n' for name, pin in pins.items()))
            staging.rename(output / 'inputs')
    except BaseException:
        if not any(output.iterdir()):
            output.rmdir()
        raise
    print(output / 'inputs')


def verify_build_inputs(directory, browser_sha, gate_sha):
    """Recheck an interrupted QA build against the two digests held by its owner."""
    root = directory.absolute()
    inputs = root / 'inputs'
    final = root / 'candidate'
    if (inputs.resolve(strict=True) != inputs or not inputs.is_dir()
            or final.exists() or final.is_symlink()):
        raise ValueError('Expected retained build inputs and an unpublished candidate')
    sums = []
    for name, expected in (('YNXBrowserNative', browser_sha), ('YNXBackendStartGate', gate_sha)):
        raw = inputs / name
        if (not expected or not re.fullmatch('[a-f0-9]{64}', expected)
                or raw.is_symlink() or not raw.is_file() or not os.access(raw, os.X_OK)
                or file_sha256(raw) != expected):
            raise ValueError(f'Retained {name} does not match the original build')
        sums.append(f'{expected}  {name}\n')
    record = inputs / 'SHA256SUMS'
    expected_record = ''.join(sums).encode('ascii')
    if (record.is_symlink() or not record.is_file() or record.stat().st_size != len(expected_record)
            or record.read_bytes() != expected_record):
        raise ValueError('Original build checksum record does not match its retained inputs')


def finish_candidate(directory, staging, browser_sha=None, gate_sha=None):
    """Publish the verified QA package alongside the raw inputs from this build."""
    root, staging = directory.absolute(), staging.absolute()
    final = root / 'candidate'
    if (root.resolve(strict=True) != root or staging.resolve(strict=True) != staging
            or staging.parent != root or not staging.name.startswith('.package.')
            or final.exists() or final.is_symlink()):
        raise ValueError('Expected the private candidate staging directory and a fresh destination')
    if browser_sha is not None or gate_sha is not None:
        verify_build_inputs(root, browser_sha, gate_sha)
    app = staging / 'YNX Browser Testnet Preview.app'
    receipt = app.with_suffix('.package.json')
    archive = staging / 'YNX-Browser-Testnet-Preview-macOS.zip'
    if (set(staging.iterdir()) != {app, receipt, archive} or not app.is_dir()
            or not receipt.is_file() or not archive.is_file()
            or any(path.is_symlink() for path in (app, receipt, archive))):
        raise ValueError('Candidate staging must contain the verified app, receipt, and ZIP')
    data = json.loads(receipt.read_bytes())
    if (data.get('schema') != 'YNX_NATIVE_LOCAL_PACKAGE_V1' or data.get('application') != str(app)
            or data.get('signing') != 'ad-hoc QA only'):
        raise ValueError('Expected the local package receipt from this build')
    if browser_sha is not None and (data.get('inputExecutableSHA256'), data.get('inputStartGateSHA256')) != (browser_sha, gate_sha):
        raise ValueError('Staged package differs from the original build selected for resumption')
    for name, field in (('YNXBrowserNative', 'inputExecutableSHA256'), ('YNXBackendStartGate', 'inputStartGateSHA256')):
        raw = root / 'inputs' / name
        if raw.resolve(strict=True) != raw or file_sha256(raw) != data.get(field):
            raise ValueError(f'Package and retained {name} come from different build inputs')
    data['application'] = str(final / app.name)
    data['qaArchive'] = {'file': archive.name, 'sha256': file_sha256(archive),
                         'bytes': archive.stat().st_size}
    receipt.write_text(json.dumps(data, indent=2) + '\n')
    staging.rename(final)


def local_signers():
    result = subprocess.run(['/usr/bin/security', 'find-identity', '-v', '-p', 'codesigning'],
                            text=True, capture_output=True, check=True, timeout=15)
    return re.findall(r'^\s*\d+\) ([A-Fa-f0-9]{40}) "Developer ID Application: [^"\n]+ \(([A-Z0-9]{10})\)"\s*$',
                      result.stdout, re.MULTILINE)


def reviewed_team(info):
    if info.get('CFBundleIdentifier') != 'com.ynxweb4.browser.macos':
        raise ValueError('Expected the reviewed ordinary Browser bundle identifier')
    team = info.get('YNXReviewedTeamIdentifier')
    if not isinstance(team, str) or not re.fullmatch('[A-Z0-9]{10}', team):
        raise ValueError('Reviewed Apple Team missing from the normal source template')
    return team


def verify_distribution_code(path, requirement):
    subprocess.run(['/usr/bin/codesign', '--verify', '--strict', '--all-architectures',
                    '-R=' + requirement, str(path)], check=True, timeout=40)
    details = subprocess.run(['/usr/bin/codesign', '-d', '--verbose=4', str(path)],
                             check=True, text=True, capture_output=True, timeout=15).stderr
    if not re.search(r'^CodeDirectory .*flags=0x[0-9a-f]+\([^)]*\bruntime\b', details, re.M):
        raise ValueError(f'Missing hardened runtime in {path.name}')
    if not re.search(r'^Timestamp=\S+', details, re.M):
        raise ValueError(f'Missing secure timestamp in {path.name}')


STANDARD_ARCHIVE = 'YNX-Browser-Standard-macOS.zip'
ROUTED_ARCHIVE = 'YNX-Browser-and-Route-Filter-macOS.zip'
STANDARD_APP = 'YNX Browser.app'


def unpack_app_archive(archive, directory, names):
    # Check metadata entries too, before ditto restores resource forks.
    with zipfile.ZipFile(archive) as contents:
        for member in contents.infolist():
            path = Path(member.filename)
            if (not path.parts or path.parts[0] not in (*names, '__MACOSX')
                    or '..' in path.parts or ((member.external_attr >> 16) & 0o170000) == 0o120000):
                raise ValueError('Unexpected path or link in Browser archive')
    directory.mkdir(mode=0o700)
    subprocess.run(['/usr/bin/ditto', '-x', '-k', str(archive), str(directory)], check=True, timeout=120)
    if {item.name for item in directory.iterdir()} != set(names):
        raise ValueError('Extracted applications differ from the expected distribution')
    return directory / STANDARD_APP


def verify_browser_app(app, receipt, *, routed):
    info = plistlib.loads((app / 'Contents/Info.plist').read_bytes())
    team = reviewed_team(info)
    if (info.get('CFBundleExecutable') != 'YNXBrowserNative' or team != receipt['reviewedTeamIdentifier']
            or 'YNXPrivacyRouteMode' in info or (app / 'Contents/Library/SystemExtensions').exists()):
        raise ValueError('Browser role or Team differs from the signing receipt')
    if not routed and any(key in info for key in ROUTE_DECLARATIONS):
        raise ValueError('Standard Browser cannot declare packaged route modes')
    if routed:
        if 'YNXStandardBrowserOnly' in info:
            raise ValueError('Expected the Browser assembled with route helpers')
    elif info.get('YNXStandardBrowserOnly') is not True or (app / 'Contents/Helpers').exists():
        raise ValueError('Expected the Standard Browser without route helpers')
    if file_sha256(app / 'Contents/MacOS/YNXBrowserNative') != receipt['signedExecutableSHA256']:
        raise ValueError('Signed executable differs from the pinned signing receipt')
    identity = receipt['signingIdentitySHA1']
    if not re.fullmatch('[A-Fa-f0-9]{40}', identity):
        raise ValueError('Invalid signing identity in the pinned receipt')
    requirement = (DEVELOPER_ID + f' and certificate leaf[subject.OU] = "{team}"'
                   + f' and identifier "com.ynxweb4.browser.macos" and certificate leaf = H"{identity}"')
    verify_distribution_code(app, requirement)
    return info


def verify_browser_component_version(component, parent, name):
    for key in ('CFBundleVersion', 'CFBundleShortVersionString'):
        expected = parent.get(key)
        if not isinstance(expected, str) or not expected.strip() or component.get(key) != expected:
            raise ValueError(f'{name} version differs from its enclosing application ({key})')


def verify_nym_proof(helper, role, receipt, team, provider_sha):
    record = receipt.get('nymProofHelper')
    relative = 'Contents/Helpers/YNX Nym Probe.app'
    if (not isinstance(record, dict) or record.get('relativePath') != relative
            or not isinstance(record.get('binarySHA256'), str)
            or re.fullmatch('[a-f0-9]{64}', record['binarySHA256']) is None
            or role.get('YNXNymProofHelperSHA256') != record['binarySHA256']):
        raise ValueError('Nym proof helper binding differs from the signing receipt')
    proof = helper / relative
    metadata = proof / 'Contents/Info.plist'
    executable = proof / 'Contents/MacOS/YNXBrowserNative'
    try:
        if (not proof.is_dir() or not metadata.is_file() or not executable.is_file()
                or any(path.resolve(strict=True) != path for path in (proof, metadata, executable))):
            raise ValueError('Nym proof helper must use its real fixed bundle and executable paths')
        proof_info = plistlib.loads(metadata.read_bytes())
    except OSError:
        raise ValueError('Nym proof helper files are missing or unreadable') from None
    identifier = 'com.ynxweb4.browser.route.nym.probe'
    if (not isinstance(proof_info, dict) or proof_info.get('CFBundleIdentifier') != identifier
            or proof_info.get('CFBundleExecutable') != 'YNXBrowserNative'
            or proof_info.get('CFBundlePackageType') != 'APPL'
            or proof_info.get('YNXReviewedTeamIdentifier') != team
            or proof_info.get('YNXNymProofHelper') is not True
            or proof_info.get('LSBackgroundOnly') is not True
            or 'YNXPrivacyRouteMode' in proof_info or 'CFBundleURLTypes' in proof_info
            or any(key in proof_info for key in ROUTE_DECLARATIONS)
            or proof_info.get('YNXRouteFilterProviderSHA256') != provider_sha
            or file_sha256(executable) != record['binarySHA256']):
        raise ValueError('Nym proof helper role, provider or bytes differ from the signing receipt')
    verify_browser_component_version(proof_info, role, 'Nym proof helper')
    configuration = packager['validate_nym_proof_configuration'](
        role.get('YNXNymProofOrigin'), role.get('YNXNymProofResponseSHA256'))
    if (configuration != receipt.get('nymProofResourceConfiguration')
            or configuration is not None and ('nym' not in receipt['bundledBackends']
                or role['YNXNymProofOrigin'] != configuration['origin'])):
        raise ValueError('Nym proof resource configuration differs from the signing receipt')
    requirement = (DEVELOPER_ID + f' and certificate leaf[subject.OU] = "{team}"'
                   + f' and identifier "{identifier}"')
    verify_distribution_code(proof, requirement)
    identity = packager['signature_identity'](proof)
    if (identity.get('identifier') != identifier or identity.get('teamIdentifier') != team
            or re.fullmatch('[a-f0-9]{40}', identity.get('codeDirectoryHash', '')) is None
            or identity != record.get('codeSignature')):
        raise ValueError('Nym proof helper signature differs from the signing receipt')


def verify_packaged_backend(application, mode, supply):
    relative = RESOURCE_PATHS[mode]
    root = application / 'Contents/Resources' / relative
    if supply is None:
        if root.exists() or root.is_symlink():
            raise ValueError(f'Unexpected {mode} backend in {application.name}')
        return
    pins = supply.get('filesSHA256') if isinstance(supply, dict) else None
    if (not isinstance(pins, dict) or 'manifest.json' not in pins or supply.get('resourcePath') != relative
            or root.resolve() != root or not root.is_dir()):
        raise ValueError(f'Invalid {mode} backend location or signing receipt')
    seen = set()
    for path in root.rglob('*'):
        if path.is_symlink():
            raise ValueError(f'Unexpected link in {mode} backend')
        if path.is_dir():
            continue
        name = path.relative_to(root).as_posix()
        if name not in pins or notary_file(path) != pins[name]:
            raise ValueError(f'{mode} backend content differs from its signing receipt: {name}')
        seen.add(name)
    if seen != pins.keys():
        raise ValueError(f'Missing {mode} backend resources in {application.name}')



ROUTE_HELPERS = {'tor': 'YNX Tor Route.app', 'nym': 'YNX Nym Route.app'}
ROUTE_DECLARATIONS = ('YNXPackagedRouteModes', 'packagedRouteModes')
NYM_PROOF_INFO = ('YNXNymProofHelper', 'YNXNymProofHelperSHA256', 'YNXNymProofOrigin', 'YNXNymProofResponseSHA256')
NYM_PROOF_RECEIPT = ('nymProofHelper', 'nymProofResourceConfiguration', 'nymProofNetworkValidated')


def reviewed_route_modes(receipt, info=None):
    """Pinned artifact selection only; neither a qualification nor permission."""
    pins, gates, supplies = (receipt.get(key) for key in
                             ('routedExecutables', 'backendStartGates', 'bundledBackends'))
    signatures = receipt.get('codeSignatures')
    if (not isinstance(pins, dict) or not pins or not set(pins) <= set(ROUTE_HELPERS)
            or not isinstance(gates, dict) or set(gates) != set(pins)
            or any(not isinstance(pin, str) or re.fullmatch('[a-f0-9]{64}', pin) is None
                   for pin in [*pins.values(), *gates.values()])
            or not isinstance(supplies, dict) or not supplies or not set(supplies) <= set(pins)
            or any(not isinstance(value, dict) for value in supplies.values())
            or not isinstance(signatures, dict) or set(signatures) != {'ordinary', *pins}
            or any(not isinstance(value, dict) for value in signatures.values())
            or 'YNXPackagedRouteModes' in receipt):
        raise ValueError('Route helper, supply, gate or signature set differs from the signing receipt')
    modes = set(pins)
    declared = 'packagedRouteModes' in receipt
    if declared:
        value = receipt['packagedRouteModes']
        if (type(value) is not list or any(type(mode) is not str for mode in value)
                or value != sorted(modes) or modes != set(supplies)):
            raise ValueError('Invalid declared packaged route modes')
    elif modes != set(ROUTE_HELPERS):
        raise ValueError('Single route helper requires explicit packaged route modes')
    # Older dual-helper candidates may contain only one selected backend. They
    # still verify BOTH helper roles, including the old Nym proof helper.
    if info is not None:
        if (('YNXPackagedRouteModes' in info) != declared
                or declared and info['YNXPackagedRouteModes'] != receipt['packagedRouteModes']
                or declared and (type(info['YNXPackagedRouteModes']) is not list
                                 or any(type(mode) is not str for mode in info['YNXPackagedRouteModes']))
                or 'packagedRouteModes' in info):
            raise ValueError('Main application packaged route declaration differs from its receipt')
    if 'nym' not in modes and any(key in receipt for key in NYM_PROOF_RECEIPT):
        raise ValueError('A package without a Nym helper cannot contain Nym proof metadata')
    return modes


def require_distribution_roles(receipt, *, routed):
    if routed:
        return reviewed_route_modes(receipt)
    if (not isinstance(receipt.get('codeSignatures'), dict)
            or set(receipt['codeSignatures']) != {'ordinary'}
            or any(key in receipt for key in ROUTE_DECLARATIONS)):
        raise ValueError('Expected the original Standard distribution without routed signatures or declarations')
    return set()


def verify_routed_pair(app, info, receipt):
    modes = reviewed_route_modes(receipt, info)
    if 'nym' not in modes and any(key in info for key in NYM_PROOF_INFO):
        raise ValueError('A package without a Nym helper cannot contain Nym proof metadata')
    helpers = app / 'Contents/Helpers'
    if (helpers.resolve() != helpers or not helpers.is_dir()
            or {path.name for path in helpers.iterdir()} != {ROUTE_HELPERS[mode] for mode in modes}):
        raise ValueError('Actual route helper set differs from the signing receipt')
    team = receipt['reviewedTeamIdentifier']
    binding = receipt.get('normalRouteFilterProviderBinding')
    provider_sha = binding.get('providerExecutableSHA256') if isinstance(binding, dict) else None
    if not isinstance(provider_sha, str) or not re.fullmatch('[a-f0-9]{64}', provider_sha):
        raise ValueError('Missing signed provider executable digest')
    host = app.parent / FILTER_HOST
    review = verify_companion(host, team, provider_sha)
    if receipt.get('routeFilterHost') != {'bundleName': FILTER_HOST, 'review': review}:
        raise ValueError('Filter companion differs from the signed pair receipt')
    setup = None
    if review['routeFilterSetupSupported']:
        setup = {'hostSHA256': review['hostExecutableSHA256'], 'providerSHA256': provider_sha}
    if info.get('YNXRouteFilterSetup') != setup or receipt.get('routeFilterSetup') != setup:
        raise ValueError('Browser filter setup differs from the signed companion')
    pins = receipt.get('routedExecutables')
    gates = receipt.get('backendStartGates')
    supplies = receipt['bundledBackends']
    if (info.get('YNXRoutedExecutableSHA256') != pins
            or info.get('YNXBundledPrivacyBackends') != supplies):
        raise ValueError('Browser route helpers or supplies differ from the signing receipt')
    for route in RESOURCE_PATHS:
        verify_packaged_backend(app, route, supplies.get(route))
    for mode in sorted(modes):
        bundle_name = ROUTE_HELPERS[mode]
        helper = app / 'Contents/Helpers' / bundle_name
        if helper.resolve() != helper or not helper.is_dir():
            raise ValueError('Route helper must use its exact real path')
        role = plistlib.loads((helper / 'Contents/Info.plist').read_bytes())
        if not isinstance(role, dict) or any(key in role for key in ROUTE_DECLARATIONS):
            raise ValueError('Nested route helper cannot declare packaged route modes')
        if mode != 'nym' and any(key in role for key in NYM_PROOF_INFO):
            raise ValueError('Non-Nym helper cannot contain Nym proof metadata')
        nested = helper / 'Contents/Helpers'
        expected_nested = {'YNXBackendStartGate'} | ({'YNX Nym Probe.app'} if mode == 'nym' else set())
        if nested.resolve() != nested or not nested.is_dir() or {p.name for p in nested.iterdir()} != expected_nested:
            raise ValueError('Nested helper set differs from the signing receipt')
        verify_browser_component_version(role, info, f'{mode} helper')
        gate = helper / 'Contents/Helpers/YNXBackendStartGate'
        identifier = f'com.ynxweb4.browser.route.{mode}'
        if (role.get('CFBundleIdentifier') != identifier or role.get('YNXPrivacyRouteMode') != mode
                or role.get('YNXReviewedTeamIdentifier') != team or role.get('YNXRouteFilterProviderSHA256') != provider_sha
                or file_sha256(helper / 'Contents/MacOS/YNXBrowserNative') != pins[mode]):
            raise ValueError(f'{mode} helper differs from the reviewed route or provider')
        if (gate.resolve() != gate or not gate.is_file() or not os.access(gate, os.X_OK)
                or role.get('YNXBackendStartGateSHA256') != gates[mode] or notary_file(gate) != gates[mode]):
            raise ValueError(f'{mode} backend start gate differs from its signing receipt')
        expected = {mode: supplies[mode]} if mode in supplies else {}
        if role.get('YNXBundledPrivacyBackends', {}) != expected:
            raise ValueError(f'{mode} helper backend selection differs from its signing receipt')
        for route in RESOURCE_PATHS:
            verify_packaged_backend(helper, route, expected.get(route))
        if mode == 'nym':
            verify_nym_proof(helper, role, receipt, team, provider_sha)
    subprocess.run(['/usr/bin/codesign', '--verify', '--strict', '--deep', '--all-architectures', str(app)],
                   check=True, timeout=120)


def finalize_standard(candidate, receipt_sha, browser_sha, output):
    finalize_distribution(candidate, receipt_sha, browser_sha, output, routed=False)


def finalize_routed(candidate, receipt_sha, browser_sha, output):
    finalize_distribution(candidate, receipt_sha, browser_sha, output, routed=True)


def publish_fresh_directory(source, destination):
    # macOS renamex_np with RENAME_EXCL also preserves an empty directory
    # created by another owner during notarization and final verification.
    rename = ctypes.CDLL(None, use_errno=True).renamex_np
    rename.argtypes = (ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint)
    rename.restype = ctypes.c_int
    if rename(os.fsencode(source), os.fsencode(destination), 0x00000004) != 0:
        error = ctypes.get_errno()
        raise OSError(error, os.strerror(error), str(destination))


def finalize_distribution(candidate, receipt_sha, browser_sha, output, *, routed):
    """Consume the authorized signer's pinned archive after Apple accepts its submission."""
    archive_name = ROUTED_ARCHIVE if routed else STANDARD_ARCHIVE
    names = (STANDARD_APP, FILTER_HOST) if routed else (STANDARD_APP,)
    candidate = candidate.resolve(strict=True)
    receipt = parse_notary_json(pinned_receipt_bytes(candidate / 'YNX Browser.package.json', receipt_sha,
        'Signing receipt differs from the independently supplied digest'))
    if (not isinstance(receipt, dict) or receipt.get('schema') != 'YNX_NATIVE_DEVELOPER_ID_CANDIDATE_V1'
            or receipt.get('signing') != 'Developer ID Application'
            or not re.fullmatch('[a-f0-9]{64}', browser_sha) or receipt.get('inputExecutableSHA256') != browser_sha
            or not isinstance(receipt.get('codeSignatures'), dict)
            or not isinstance(receipt.get('distributionArchive'), dict)
            or receipt['distributionArchive'].get('file') != archive_name
            or not all(isinstance(receipt.get(key), str) for key in
                       ('signedExecutableSHA256', 'reviewedTeamIdentifier', 'signingIdentitySHA1'))):
        raise ValueError('Expected the reviewed Developer ID candidate for this Browser input and distribution')
    require_distribution_roles(receipt, routed=routed)
    supplies = receipt.get('bundledBackends')
    if not isinstance(supplies, dict) or bool(supplies) != routed or not set(supplies) <= {'tor', 'nym'}:
        raise ValueError('Unexpected backend supplies for this distribution')
    output = output.absolute()
    if (output.resolve() != output or not output.parent.is_dir() or output.exists()
            or output.is_symlink() or candidate in output.parents):
        raise ValueError('Provide a fresh output directory outside the signed candidate')
    with tempfile.TemporaryDirectory(dir=output.parent, prefix='.ynx-notarized-') as work:
        work = Path(work)
        original_zip = work / 'signed.zip'
        shutil.copyfile(candidate / archive_name, original_zip)
        if file_sha256(original_zip) != receipt['distributionArchive'].get('sha256'):
            raise ValueError('Archive differs from the pinned Developer ID candidate')
        app = unpack_app_archive(original_zip, work / 'working-copy', names)
        info = verify_browser_app(app, receipt, routed=routed)
        if routed:
            verify_routed_pair(app, info, receipt)
        for name in names:
            subprocess.run(['/usr/bin/xcrun', 'stapler', 'staple', str(app.parent / name)], check=True, timeout=180)
        ready = work / 'ready'
        ready.mkdir(mode=0o700)
        archive = ready / archive_name
        delivery = archive_installable_apps(app.parent, archive, include_filter=routed)
        delivered_app = unpack_app_archive(archive, work / 'roundtrip', names)
        info = verify_browser_app(delivered_app, receipt, routed=routed)
        if routed:
            verify_routed_pair(delivered_app, info, receipt)
        for name in names:
            final_app = str(delivered_app.parent / name)
            subprocess.run(['/usr/bin/xcrun', 'stapler', 'validate', final_app], check=True, timeout=120)
            subprocess.run(['/usr/sbin/spctl', '--assess', '--type', 'execute', '--verbose=2', final_app],
                           check=True, timeout=120)
        schema = 'YNX_ROUTED_STAPLED_ARCHIVE_V1' if routed else 'YNX_STANDARD_STAPLED_ARCHIVE_V1'
        result = {'schema': schema, 'candidateReceiptSHA256': receipt_sha,
                  'inputExecutableSHA256': browser_sha, 'signedExecutableSHA256': receipt['signedExecutableSHA256'],
                  'reviewedTeamIdentifier': receipt['reviewedTeamIdentifier'], 'appVersion': info['CFBundleShortVersionString'],
                  'build': info['CFBundleVersion'], 'distributionArchive': delivery,
                  'stapledTicketValidated': True, 'gatekeeperAssessmentPassed': True,
                  'installed': False, 'launched': False}
        if routed:
            result.update(applications=list(names), suppliedRoutes=sorted(supplies), platformIsolationAdmitted=False)
        (ready / 'distribution.json').write_text(json.dumps(result, indent=2) + '\n')
        publish_fresh_directory(ready, output)


def notary_file(path, *, json_bytes=False):
    limit = 8_000_000 if json_bytes else 1_073_741_824
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    try:
        before = os.fstat(fd)
        if not stat.S_ISREG(before.st_mode) or not 0 < before.st_size <= limit:
            raise ValueError('Notarization input is not a bounded regular file')
        digest, chunks, count = hashlib.sha256(), [], 0
        while True:
            data = os.read(fd, min(65536, limit + 1 - count))
            if not data:
                break
            count += len(data)
            if count > limit:
                raise ValueError('Notarization input exceeded its byte bound')
            digest.update(data)
            if json_bytes:
                chunks.append(data)
        after = os.fstat(fd)
        if count != before.st_size or (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns) != (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns):
            raise ValueError('Notarization input changed while reading')
        return b''.join(chunks) if json_bytes else digest.hexdigest()
    finally:
        os.close(fd)


def pinned_receipt_bytes(path, expected_sha, mismatch):
    if not isinstance(expected_sha, str) or not re.fullmatch('[a-f0-9]{64}', expected_sha):
        raise ValueError(mismatch)
    raw = notary_file(path, json_bytes=True)
    if hashlib.sha256(raw).hexdigest() != expected_sha:
        raise ValueError(mismatch)
    return raw


def notary_json(path):
    return parse_notary_json(notary_file(path, json_bytes=True))


def parse_notary_json(raw):
    # Apple JSON and our local receipts are bounded DATA, never a trust override.
    def unique(items):
        value = dict(items)
        if len(value) != len(items):
            raise ValueError('Duplicate notarization JSON field')
        return value
    def invalid(_):
        raise ValueError('Nonfinite notarization JSON value')
    value = json.loads(raw, object_pairs_hook=unique, parse_constant=invalid)
    if not isinstance(value, dict):
        raise ValueError('Expected a notarization JSON object')
    return value


def notary_write(path, value):
    with Path(path).open('x') as stream:
        json.dump(value, stream, indent=2)
        stream.write('\n')
        stream.flush()
        os.fsync(stream.fileno())
    Path(path).chmod(0o600)


def notary_output(output):
    output = Path(output).absolute()
    if output.resolve() != output or not output.parent.is_dir():
        raise ValueError('Notarization output needs a fresh path under a real parent')
    output.mkdir(mode=0o700)
    return output


def notary_profile(profile):
    if (not isinstance(profile, str) or not 1 <= len(profile) <= 128
            or profile.startswith('-') or any(ord(c) < 32 or ord(c) == 127 for c in profile)):
        raise ValueError('Provide the existing signing owner keychain profile reference')
    return profile


def notary_uuid(value):
    if not isinstance(value, str):
        raise ValueError('Missing Apple submission identifier')
    return str(uuid.UUID(value))


def invoke_notary(argv, output, label, timeout):
    """Own one finite Apple CLI call; retain raw output even on UNKNOWN writes."""
    stdout, stderr = output / (label + '.stdout'), output / (label + '.stderr')
    failure = None
    def cancel(_number, _frame):
        raise KeyboardInterrupt()
    old_handlers = {}
    with stdout.open('xb') as out, stderr.open('xb') as err:
        child = subprocess.Popen(argv, stdout=out, stderr=err, stdin=subprocess.DEVNULL, start_new_session=True)
        try:
            for number in (signal.SIGINT, signal.SIGTERM):
                old_handlers[number] = signal.signal(number, cancel)
            child.wait(timeout=timeout)
        except BaseException as error:
            failure = error
            for number in old_handlers:
                signal.signal(number, signal.SIG_IGN)
            if child.poll() is None:
                try:
                    os.killpg(child.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    try:
                        os.killpg(child.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    child.wait()
        finally:
            for number, handler in old_handlers.items():
                signal.signal(number, handler)
    stdout.chmod(0o600); stderr.chmod(0o600)
    record = {'argv': argv, 'pid': child.pid, 'originalWait': child.returncode,
              'reaped': child.poll() is not None, 'timedOut': isinstance(failure, subprocess.TimeoutExpired),
              'interrupted': isinstance(failure, KeyboardInterrupt),
              'stdoutSHA256': file_sha256(stdout), 'stderrSHA256': file_sha256(stderr)}
    notary_write(output / (label + '-process.json'), record)
    if failure is not None and not isinstance(failure, subprocess.TimeoutExpired):
        raise failure
    return record


def submit_standard(candidate, receipt_sha, browser_sha, profile, output):
    return submit_distribution(candidate, receipt_sha, browser_sha, profile, output, routed=False)


def submit_routed(candidate, receipt_sha, browser_sha, profile, output):
    return submit_distribution(candidate, receipt_sha, browser_sha, profile, output, routed=True)


def submit_distribution(candidate, receipt_sha, browser_sha, profile, output, *, routed):
    """Signing owner only: upload this verified distribution snapshot exactly once.

    No credential provisioning or identity/Team override. A lost submit response
    is UNKNOWN and is never retried by this command or by notarization-status.
    """
    profile = notary_profile(profile)
    archive_name = ROUTED_ARCHIVE if routed else STANDARD_ARCHIVE
    names = (STANDARD_APP, FILTER_HOST) if routed else (STANDARD_APP,)
    schema_prefix = 'YNX_ROUTED_NOTARY' if routed else 'YNX_STANDARD_NOTARY'
    candidate = Path(candidate).absolute()
    if candidate.resolve(strict=True) != candidate or not candidate.is_dir():
        raise ValueError('Expected the real original signing candidate directory')
    receipt_path = candidate / 'YNX Browser.package.json'
    receipt_bytes = pinned_receipt_bytes(receipt_path, receipt_sha,
        'Signing receipt differs from its independently supplied digest')
    receipt = parse_notary_json(receipt_bytes)
    if (receipt.get('schema') != 'YNX_NATIVE_DEVELOPER_ID_CANDIDATE_V1'
            or receipt.get('signing') != 'Developer ID Application'
            or not isinstance(browser_sha, str) or not re.fullmatch('[a-f0-9]{64}', browser_sha)
            or receipt.get('inputExecutableSHA256') != browser_sha
            or not isinstance(receipt.get('bundledBackends'), dict)
            or bool(receipt['bundledBackends']) != routed
            or not set(receipt['bundledBackends']) <= {'tor', 'nym'}
            or not isinstance(receipt.get('codeSignatures'), dict)
            or not all(isinstance(receipt.get(key), str) for key in
                       ('signedExecutableSHA256', 'reviewedTeamIdentifier', 'signingIdentitySHA1'))
            or not isinstance(receipt.get('distributionArchive'), dict)
            or receipt['distributionArchive'].get('file') != archive_name):
        raise ValueError('Expected the original Standard or routed Developer ID candidate for this command')
    require_distribution_roles(receipt, routed=routed)
    archive_sha = receipt['distributionArchive'].get('sha256')
    if not isinstance(archive_sha, str) or not re.fullmatch('[a-f0-9]{64}', archive_sha):
        raise ValueError('Missing exact signed distribution archive digest')
    output = Path(output).absolute()
    if candidate == output or candidate in output.parents:
        raise ValueError('Keep notarization records outside the original candidate')
    output = notary_output(output)
    # Upload only a private snapshot whose bytes and signature were checked.
    snapshot = output / archive_name
    shutil.copyfile(candidate / archive_name, snapshot); snapshot.chmod(0o600)
    if file_sha256(snapshot) != archive_sha:
        raise ValueError('Archive differs from the pinned signing receipt')
    app = unpack_app_archive(snapshot, output / 'input-check', names)
    info = verify_browser_app(app, receipt, routed=routed)
    if routed:
        verify_routed_pair(app, info, receipt)
    if notary_file(receipt_path) != receipt_sha:
        raise ValueError('Signing receipt changed during distribution verification')
    saved_receipt = output / 'signing-receipt.json'
    with saved_receipt.open('xb') as stream:
        os.fchmod(stream.fileno(), 0o600)
        stream.write(receipt_bytes)
        stream.flush()
        os.fsync(stream.fileno())
    if notary_file(saved_receipt) != receipt_sha:
        raise ValueError('Archived signing receipt differs from the verified receipt')
    request = {'schema': schema_prefix + '_REQUEST_V1',
               'candidateDirectory': str(candidate), 'candidateReceiptSHA256': receipt_sha,
               'inputExecutableSHA256': browser_sha, 'signedExecutableSHA256': receipt['signedExecutableSHA256'],
               'reviewedTeamIdentifier': receipt['reviewedTeamIdentifier'],
               'archiveFile': archive_name, 'archiveSHA256': archive_sha,
               'startedUTC': datetime.datetime.now(datetime.timezone.utc).isoformat(),
               'submissionState': 'UNKNOWN_UNTIL_ORIGINAL_SUBMIT_RESPONSE',
               'automaticResubmission': False}
    if routed:
        request.update(applications=list(names),
            providerExecutableSHA256=receipt['normalRouteFilterProviderBinding']['providerExecutableSHA256'],
            hostExecutableSHA256=receipt['routeFilterHost']['review']['hostExecutableSHA256'],
            routedExecutables=receipt['routedExecutables'])
    notary_write(output / 'request.json', request)  # Durable custody before upload.
    result = {'schema': schema_prefix + '_SUBMISSION_V1',
              'requestSHA256': file_sha256(output / 'request.json'),
              'submissionID': None, 'state': 'UNKNOWN', 'appleAccepted': False,
              'automaticResubmission': False, 'installed': False, 'launched': False}
    try:
        call = invoke_notary(['/usr/bin/xcrun', 'notarytool', 'submit', str(snapshot),
                              '--keychain-profile', profile, '--output-format', 'json', '--no-wait'],
                             output, 'submit', 300)
        result['processReceiptSHA256'] = file_sha256(output / 'submit-process.json')
        response = notary_json(output / 'submit.stdout')
        result['submissionID'] = notary_uuid(response.get('id'))
        if call['originalWait'] == 0 and not call['timedOut']:
            result['state'] = 'SUBMISSION_RECORDED_STATUS_NOT_YET_CHECKED'
    except (ValueError, OSError, subprocess.SubprocessError, KeyboardInterrupt) as error:
        # Raw output/request remain available. An upload may have reached Apple.
        # Never infer rejection or submit again after a timeout/bad response.
        result['localFailureType'] = type(error).__name__
    notary_write(output / 'submission.json', result)
    return result


def notarization_status(submission_receipt, submission_sha, profile, output):
    """Read the original saved ID only; never uploads and never grants execution."""
    profile = notary_profile(profile)
    submission_receipt = Path(submission_receipt).absolute()
    if submission_receipt.resolve(strict=True) != submission_receipt:
        raise ValueError('Original submission receipt digest mismatch')
    submission = parse_notary_json(pinned_receipt_bytes(submission_receipt, submission_sha,
        'Original submission receipt digest mismatch'))
    directory = submission_receipt.parent
    schemas = {'YNX_STANDARD_NOTARY_SUBMISSION_V1': False, 'YNX_ROUTED_NOTARY_SUBMISSION_V1': True}
    if submission.get('schema') not in schemas:
        raise ValueError('Original request/submission binding mismatch')
    request = parse_notary_json(pinned_receipt_bytes(directory / 'request.json', submission.get('requestSHA256'),
        'Original request/submission binding mismatch'))
    routed = schemas[submission['schema']]
    archive_name = ROUTED_ARCHIVE if routed else STANDARD_ARCHIVE
    names = (STANDARD_APP, FILTER_HOST) if routed else (STANDARD_APP,)
    schema_prefix = 'YNX_ROUTED_NOTARY' if routed else 'YNX_STANDARD_NOTARY'
    identifier = notary_uuid(submission.get('submissionID'))
    if (request.get('schema') != schema_prefix + '_REQUEST_V1'
            or request.get('archiveFile') != archive_name
            or notary_file(directory / archive_name) != request.get('archiveSHA256')):
        raise ValueError('Original submitted archive or signing receipt changed')
    signing = parse_notary_json(pinned_receipt_bytes(directory / 'signing-receipt.json',
        request.get('candidateReceiptSHA256'), 'Original submitted archive or signing receipt changed'))
    if (not isinstance(request.get('candidateDirectory'), str) or not request['candidateDirectory']
            or any(request.get(key) != signing.get(key) for key in
                   ('inputExecutableSHA256', 'signedExecutableSHA256', 'reviewedTeamIdentifier'))):
        raise ValueError('Original request metadata differs from its signing receipt')
    if (not isinstance(signing.get('codeSignatures'), dict)
            or not isinstance(signing.get('bundledBackends'), dict)
            or bool(signing['bundledBackends']) != routed
            or not set(signing['bundledBackends']) <= {'tor', 'nym'}):
        raise ValueError('Original submission distribution kind differs from its signing receipt')
    require_distribution_roles(signing, routed=routed)
    if routed:
        binding = signing.get('normalRouteFilterProviderBinding')
        companion = signing.get('routeFilterHost')
        if (request.get('applications') != list(names) or not isinstance(binding, dict)
                or not isinstance(companion, dict) or not isinstance(companion.get('review'), dict)
                or request.get('providerExecutableSHA256') != binding.get('providerExecutableSHA256')
                or request.get('hostExecutableSHA256') != companion['review'].get('hostExecutableSHA256')
                or request.get('routedExecutables') != signing.get('routedExecutables')):
            raise ValueError('Original submitted companion/helper binding changed')
    output = notary_output(output)
    result = {'schema': schema_prefix + '_STATUS_V1', 'submissionReceiptSHA256': submission_sha,
              'requestSHA256': submission['requestSHA256'], 'submissionID': identifier,
              'archiveSHA256': request['archiveSHA256'], 'state': 'UNKNOWN', 'appleAccepted': False,
              'automaticResubmission': False, 'installed': False, 'launched': False,
              'checkedUTC': datetime.datetime.now(datetime.timezone.utc).isoformat()}
    try:
        call = invoke_notary(['/usr/bin/xcrun', 'notarytool', 'info', identifier,
                              '--keychain-profile', profile, '--output-format', 'json'], output, 'info', 60)
        result['infoProcessReceiptSHA256'] = file_sha256(output / 'info-process.json')
        info_bytes = notary_file(output / 'info.stdout', json_bytes=True)
        result['infoResponseSHA256'] = hashlib.sha256(info_bytes).hexdigest()
        info = parse_notary_json(info_bytes)
        if call['originalWait'] or call['timedOut'] or notary_uuid(info.get('id')) != identifier:
            raise ValueError('Apple status response is incomplete or belongs to another submission')
        status = info.get('status'); result['observedAppleStatus'] = status
        if status == 'In Progress':
            result['state'] = 'IN_PROGRESS'
        elif status in ('Accepted', 'Invalid', 'Rejected'):
            call = invoke_notary(['/usr/bin/xcrun', 'notarytool', 'log', identifier,
                                  '--keychain-profile', profile], output, 'log', 60)
            result['logProcessReceiptSHA256'] = file_sha256(output / 'log-process.json')
            log_bytes = notary_file(output / 'log.stdout', json_bytes=True)
            log = parse_notary_json(log_bytes)
            if (call['originalWait'] or call['timedOut'] or notary_uuid(log.get('jobId')) != identifier
                    or log.get('status') != status
                    or ('sha256' in log and log['sha256'] != request['archiveSHA256'])):
                raise ValueError('Apple terminal log does not match the original submission')
            result.update(state=status.upper(), appleAccepted=status == 'Accepted',
                          terminalLogSHA256=hashlib.sha256(log_bytes).hexdigest())
        else:
            raise ValueError('Unrecognized Apple submission status')
    except (ValueError, OSError, subprocess.SubprocessError, KeyboardInterrupt) as error:
        result['localFailureType'] = type(error).__name__
    if result['appleAccepted']:
        # This is the original finalizer, which still requires actual Apple tickets,
        # Developer ID signature checks and final Gatekeeper assessment. JSON is
        # only provenance, never a replacement for any of those checks.
        result['nextFinalizeArgv'] = ['python3', str(Path(__file__)), 'finalize-routed' if routed else 'finalize-standard',
            '--candidate-directory', request['candidateDirectory'],
            '--receipt-sha256', request['candidateReceiptSHA256'],
            '--browser-sha256', request['inputExecutableSHA256'], '--output-directory', '<fresh-delivery-directory>']
    if routed:
        result.update(applications=list(names), platformIsolationAdmitted=False)
    notary_write(output / 'notarization.json', result)
    return result


class ReviewedSigner:
    def __init__(self, team, fingerprint, browser_sha, gate_sha=None):
        self.team = team
        self.fingerprint = fingerprint.upper()
        if not re.fullmatch('[A-F0-9]{40}', self.fingerprint):
            raise ValueError('Provide the exact SHA-1 fingerprint of the original signing identity')
        if (self.fingerprint, team) not in [(sha.upper(), t) for sha, t in local_signers()]:
            raise ValueError('Selected Developer ID Application identity for the reviewed Team is unavailable')
        if not re.fullmatch('[0-9a-f]{64}', browser_sha) or (gate_sha is not None and not re.fullmatch('[0-9a-f]{64}', gate_sha)):
            raise ValueError('Expected exact SHA-256 values for the reviewed build inputs')
        self.browser_sha = browser_sha
        self.gate_sha = gate_sha

    def require_inputs(self, info, binding, supplies, gate):
        if self.gate_sha is None:
            if reviewed_team(info) != self.team or binding is not None or supplies or gate is not None:
                raise ValueError('The Standard signer accepts only the ordinary Browser')
            return
        if reviewed_team(info) != self.team or not binding or not supplies or not gate:
            raise ValueError('A reviewed signed filter, at least one reviewed route, and the owned start gate are required')
        if hashlib.sha256(gate).hexdigest() != self.gate_sha:
            raise ValueError('Start gate differs from the original reviewed build')
        if 'tor' in supplies:
            self.tor_contract(supplies['tor'])
        if 'nym' in supplies:
            contract = read_contract(supplies['nym']['manifest.json'][0])
            if contract.get('runtimeTeamIdentifier') != self.team:
                raise ValueError('Nym requires the signed runtime reviewed for this distribution Team')

    def tor_contract(self, files):
        # Lazy Tor-only source selection; Standard/Nym never load Tor inputs.
        module, _raw, reviewed = _tor_build_contract() # Includes native source-literal checks.
        contract = module.read_contract(files['manifest.json'][0])
        if contract['schema'] != 'ynx-bundled-tor-signed-v2':
            raise ValueError('Formal assembly requires a reviewed signed Tor v2 contract')
        if contract != reviewed:
            raise ValueError('Tor supply manifest differs from the reviewed source contract')
        # The independently reviewed supplier Team may differ from the Browser's.
        return module, contract

    def verify_vendors(self, app, supplies):
        for mode, files in supplies.items():
            tor = self.tor_contract(files) if mode == 'tor' else None
            for name in EXECUTABLES.intersection(files):
                # Each byte string was already checked against the normal source pins.
                path = app / 'Contents/Resources' / RESOURCE_PATHS[mode] / name
                rule = DEVELOPER_ID
                if mode == 'tor':
                    module, contract = tor
                    if file_sha256(path) != files[name][2]:
                        raise ValueError('Tor staged executable differs from the reviewed supply bytes')
                    rule = module.requirement(contract, name)
                if mode == 'nym':
                    contract = read_contract(files['manifest.json'][0])
                    rule += (f' and certificate leaf[subject.OU] = "{self.team}"'
                             f' and identifier "{contract["runtimeIdentifier"]}"'
                             f' and cdhash H"{contract["runtimeCDHash"]}"')
                verify_distribution_code(path, rule)

    def sign(self, path, identifier):
        if self.gate_sha is None and identifier != 'com.ynxweb4.browser.macos':
            raise ValueError('The Standard signer cannot sign a routed component')
        is_gate = identifier == GATE_ID
        executable = path if is_gate else path / 'Contents/MacOS/YNXBrowserNative'
        expected = self.gate_sha if is_gate else self.browser_sha
        if hashlib.sha256(executable.read_bytes()).hexdigest() != expected:
            raise ValueError(f'{identifier} differs from the original reviewed executable before signing')
        args = ['/usr/bin/codesign', '--force', '--sign', self.fingerprint, '--timestamp', '--options', 'runtime']
        if is_gate:
            args.extend(['--identifier', identifier])
        subprocess.run([*args, str(path)], check=True, timeout=120)
        rule = (DEVELOPER_ID + f' and certificate leaf[subject.OU] = "{self.team}" and identifier "{identifier}"'
                + f' and certificate leaf = H"{self.fingerprint}"')
        verify_distribution_code(path, rule)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('check-identity', help='Read the normal template and list eligible identity counts only')
    export = commands.add_parser('export-build-inputs', help='Retain the original Browser and gate before signing')
    for option in ('binary', 'spawn-gate-helper', 'output-directory'):
        export.add_argument('--' + option, type=Path, required=True)
    finish = commands.add_parser('finish-candidate', help='Complete the local build-candidate staging step')
    for option in ('build-directory', 'staging-directory'):
        finish.add_argument('--' + option, type=Path, required=True)
    verify = commands.add_parser('verify-build-inputs', help='Check both original inputs before resuming QA assembly')
    verify.add_argument('--build-directory', type=Path, required=True)
    for option in ('browser-sha256', 'gate-sha256'):
        verify.add_argument('--' + option, required=True)
        finish.add_argument('--' + option)
    assemble = commands.add_parser('assemble', help='Original signer only. Writes to a fresh private directory.')
    standard = commands.add_parser('assemble-standard', help='Sign and archive only the ordinary Browser application')
    for entry in (standard, assemble):
        for option in ('binary', 'output-directory'):
            entry.add_argument('--' + option, type=Path, required=True)
        for option in ('identity-sha1', 'browser-sha256'):
            entry.add_argument('--' + option, required=True)
    assemble.add_argument('--spawn-gate-helper', type=Path, required=True)
    component = assemble.add_mutually_exclusive_group(required=True)
    component.add_argument('--route-filter-host', type=Path,
                           help='Include the original signed filter host with its embedded provider in the candidate')
    component.add_argument('--route-filter-provider', type=Path,
                           help='Bind an independently delivered provider without copying a filter host')
    for option in ('gate-sha256', 'route-filter-provider-sha256'):
        assemble.add_argument('--' + option, required=True)
    for option in ('tor-supply', 'nym-supply'):
        assemble.add_argument('--' + option, type=Path)
    assemble.add_argument('--nym-proof-origin')
    assemble.add_argument('--nym-proof-response-sha256')
    for command, role in (('finalize-standard', 'Standard Browser'), ('finalize-routed', 'Browser and route filter host')):
        finalize = commands.add_parser(command, help=f'Staple the accepted {role} and verify the final ZIP')
        finalize.add_argument('--candidate-directory', type=Path, required=True)
        finalize.add_argument('--receipt-sha256', required=True, help='Digest received from the authorized signer')
        finalize.add_argument('--browser-sha256', required=True, help='Digest of the reviewed pre-signing Browser executable')
        finalize.add_argument('--output-directory', type=Path, required=True)
    for command, description in (('submit-standard', 'verified Standard archive'),
                                 ('submit-routed', 'verified Browser and signed filter-host pair')):
        submit = commands.add_parser(command, help='Signing owner: upload one ' + description + ' and save its submission ID')
        for option in ('candidate-directory', 'output-directory'):
            submit.add_argument('--' + option, type=Path, required=True)
        for option in ('receipt-sha256', 'browser-sha256', 'keychain-profile'):
            submit.add_argument('--' + option, required=True)
    status = commands.add_parser('notarization-status', help='Read the original saved submission ID; never uploads or retries')
    for option in ('submission-receipt', 'output-directory'):
        status.add_argument('--' + option, type=Path, required=True)
    for option in ('submission-receipt-sha256', 'keychain-profile'):
        status.add_argument('--' + option, required=True)
    args = parser.parse_args()
    if args.command in ('submit-standard', 'submit-routed'):
        entry = submit_routed if args.command == 'submit-routed' else submit_standard
        result = entry(args.candidate_directory, args.receipt_sha256, args.browser_sha256,
                       args.keychain_profile, args.output_directory)
        print(json.dumps(result, indent=2))
        return 0 if result['state'] == 'SUBMISSION_RECORDED_STATUS_NOT_YET_CHECKED' else 75
    if args.command == 'notarization-status':
        result = notarization_status(args.submission_receipt, args.submission_receipt_sha256,
                                     args.keychain_profile, args.output_directory)
        print(json.dumps(result, indent=2))
        return 0 if result['appleAccepted'] else (3 if result['state'] in ('INVALID', 'REJECTED') else 75)
    if args.command in ('finalize-standard', 'finalize-routed'):
        finalize_distribution(args.candidate_directory, args.receipt_sha256, args.browser_sha256,
                              args.output_directory, routed=args.command == 'finalize-routed')
        print(args.output_directory)
        return 0
    info = packager['read_normal_template']()
    if args.command == 'export-build-inputs':
        export_build_inputs(args.binary, args.spawn_gate_helper, args.output_directory)
        return 0
    if args.command == 'verify-build-inputs':
        verify_build_inputs(args.build_directory, args.browser_sha256, args.gate_sha256)
        return 0
    if args.command == 'finish-candidate':
        finish_candidate(args.build_directory, args.staging_directory, args.browser_sha256, args.gate_sha256)
        return 0
    if args.command == 'check-identity':
        identities = local_signers()
        team = info.get('YNXReviewedTeamIdentifier')
        eligible = sum(t == team for _, t in identities)
        print(json.dumps({'developerIDIdentityCount': len(identities), 'eligibleForReviewedTeam': eligible,
                          'sourceTeamConfigured': isinstance(team, str) and re.fullmatch('[A-Z0-9]{10}', team) is not None}))
        return 0 if eligible and reviewed_team(info) else 78
    team = reviewed_team(info)
    standard_only = args.command == 'assemble-standard'
    signer = ReviewedSigner(team, args.identity_sha1, args.browser_sha256, None if standard_only else args.gate_sha256)
    host = provider = original_review = None
    if not standard_only:
        # The provider is signed separately, using the actual entitlement-enabled provisioning flow.
        host = args.route_filter_host.absolute() if args.route_filter_host else None
        provider = host / EMBEDDED_PROVIDER if host else args.route_filter_provider
        original_review = verify_companion(host, team, args.route_filter_provider_sha256) if host else None
        binding = packager['validate_route_filter_provider'](provider, args.route_filter_provider_sha256, team)
        if not host:
            verify_distribution_code(provider, DEVELOPER_ID + f' and certificate leaf[subject.OU] = "{team}"'
                                     + f' and identifier "{FILTER_PROVIDER_ID}"')
        if not binding or not (args.tor_supply or args.nym_supply):
            raise ValueError('Original signed provider and at least one normal route supply are required')
    output = args.output_directory.absolute()
    if output.resolve() != output or not output.parent.is_dir():
        raise ValueError('Output must be fresh, with an existing real parent')
    if host and host in output.parents:
        raise ValueError('Output must be outside the signed input bundle')
    output.mkdir(mode=0o700)
    final = output / 'candidate'
    with tempfile.TemporaryDirectory(dir=output, prefix='.assembly-') as temp:
        staging = Path(temp) / 'candidate'
        staging.mkdir(mode=0o700)
        app = staging / 'YNX Browser.app'
        companion = None
        if host:
            copied = staging / FILTER_HOST
            subprocess.run(['/usr/bin/ditto', str(host), str(copied)], check=True, timeout=120)
            companion = verify_companion(copied, team, args.route_filter_provider_sha256)
            if companion != original_review:
                raise ValueError('Filter companion changed while staging the candidate')
            provider = copied / EMBEDDED_PROVIDER
        if standard_only:
            packager['package'](args.binary, app, reviewed_signer=signer, standard_only=True)
        else:
            packager['package'](args.binary, app, args.tor_supply, args.nym_supply, args.spawn_gate_helper,
                                args.nym_proof_origin, args.nym_proof_response_sha256, provider,
                                args.route_filter_provider_sha256, reviewed_signer=signer,
                                route_filter_host_review=companion)
        if host and verify_companion(copied, team, args.route_filter_provider_sha256) != companion:
            raise ValueError('Filter companion changed while signing the Browser candidate')
        receipt = app.with_suffix('.package.json')
        data = json.loads(receipt.read_bytes())
        if data['inputExecutableSHA256'] != args.browser_sha256:
            raise ValueError('Original browser input changed during assembly')
        data['application'] = str(final / app.name)
        data['signingIdentitySHA1'] = signer.fingerprint
        if companion is not None:
            data['routeFilterHost'] = {'bundleName': FILTER_HOST, 'review': companion}
        if standard_only or companion is not None:
            # Keep our build-machine receipt outside the downloadable archive.
            receipt.rename(Path(temp) / receipt.name)
            archive = Path(temp) / (STANDARD_ARCHIVE if standard_only else ROUTED_ARCHIVE)
            data['distributionArchive'] = archive_installable_apps(staging, archive, include_filter=not standard_only)
            archive.rename(staging / archive.name)
        receipt.write_text(json.dumps(data, indent=2) + '\n')
        os.rename(staging, final)
    print(final)
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        sys.exit(f'Candidate assembly stopped: {error}')
