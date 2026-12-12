#!/usr/bin/env python3
"""Select a genuine signed Nym intake into a fresh, exact normal Browser source tree.

No repository file, old candidate, signing identity or runtime setting is changed.
The output invokes the existing normal build, which checks the selected source
contract again. This command never builds, signs, executes a vendor or uses a URL.
"""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path, PurePosixPath
import re
import sys
import tempfile

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
INTAKE_SHA256 = '75baeb5e587253516502e0709eea53bd7764f26204d3e8fbe5a6922bf18ce27c'
PROJECTION_SHA256 = 'e1f22a7be44850edde03b7db6bbae3aa03e65f38a558428cfa03ee64a1e8fd06'
SOURCE_PATHS = {
    'BundledNymBuildPins.swift': 'apps/browser/native/Sources/YNXBrowserCore/BundledNymBuildPins.swift',
    'bundled-supply-manifest.json': 'apps/browser/privacy-routing/nym/bundled-supply-manifest.json',
    'bundled-supply-schema.json': 'apps/browser/privacy-routing/nym/bundled-supply-schema.json',
}


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def encode(value):
    return (json.dumps(value, indent=2, sort_keys=True) + '\n').encode()


def load(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def intake_module():
    path = HERE / 'signed_supply_intake.py'
    require(path.is_file() and not path.is_symlink() and digest(path.read_bytes()) == INTAKE_SHA256,
            'original-intake-source-changed')
    return load(path, 'nym_original_build_intake')


def checked(reader, path, pin=None, maximum=2 * 1024 * 1024, executable=False):
    raw = reader.read_executable(path, maximum=maximum, require_executable=executable)
    if pin is not None:
        require(type(pin) is str and re.fullmatch('[a-f0-9]{64}', pin) is not None
                and digest(raw) == pin, 'input-pin-mismatch')
    return raw


def source_name(name):
    require(type(name) is str, 'invalid-frozen-source-path')
    path = PurePosixPath(name)
    evidence = re.fullmatch(r'evidence/(off-bundle|product-delta|search)/[A-Za-z0-9][A-Za-z0-9_.-]*\.json', name)
    require(str(path) == name and not path.is_absolute() and '..' not in path.parts and '\\' not in name
            and (name.startswith('apps/browser/') or name == '.github/workflows/browser-platform-evidence.yml'
                 or evidence is not None),
            'invalid-frozen-source-path')
    return name


def write_new(path, raw, mode=0o600):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with path.open('xb') as stream:
        stream.write(raw)
    path.chmod(mode)


def validate_intake(intake, reader, root, receipt_pin, generator):
    require(root.resolve(strict=True) == root and root.is_dir(), 'canonical-intake-root-required')
    require((root / 'RESULT.json').is_file(), 'original-signed-intake-receipt-not-supplied')
    receipt_raw = checked(reader, root / 'RESULT.json', receipt_pin)
    receipt = intake.unique_json(receipt_raw)
    require(receipt['schema'] == 'YNX_NYM_SIGNED_SUPPLY_INTAKE_V1'
            and receipt['status'] == 'SIGNED_BYTES_VERIFIED_STAGED_NOT_ADMITTED'
            and receipt['preSignCandidateSHA256'] == intake.PRESIGN_SHA256
            and receipt['preSignRuntimeSHA256'] == intake.RUNTIME_SHA256
            and all(receipt[k] is False for k in ('runtimeExecuted', 'runtimePinsUpdated', 'installed', 'activated'))
            and receipt['qualification'] == 'NOT_GRANTED', 'successful-original-intake-required')
    resource_root = root / 'resources'
    require(resource_root.resolve(strict=True) == resource_root
            and {p.name for p in resource_root.iterdir()} == intake.RESOURCE_NAMES, 'exact-intake-resources-required')
    require(set(receipt['resources']) == intake.RESOURCE_NAMES, 'receipt-resource-set-mismatch')
    values = {}
    for name in sorted(intake.RESOURCE_NAMES):
        row = receipt['resources'][name]
        raw = checked(reader, resource_root / name, row['SHA256'],
                      maximum=64 * 1024 * 1024 if name == 'nym-socks5-client' else 2 * 1024 * 1024,
                      executable=name == 'nym-socks5-client')
        require(type(row['bytes']) is int and len(raw) == row['bytes'], 'receipt-resource-size-mismatch')
        values[name] = raw
    manifest_raw = values['manifest.json']
    require(digest(manifest_raw) == receipt['manifestSHA256'], 'receipt-manifest-mismatch')
    contract = generator.read_contract(manifest_raw)
    require(contract.get('preSignRuntimeSHA256') == intake.RUNTIME_SHA256
            and contract['runtimeSHA256'] == receipt['signedRuntimeSHA256']
            and contract['runtimeBytes'] == len(values['nym-socks5-client']), 'signed-successor-contract-required')
    require(all(digest(values[name]) == pin for name, pin in generator.resource_pins(contract).items()),
            'contract-resource-mismatch')
    require(digest(reader.payload_projection(values['nym-socks5-client'])) == PROJECTION_SHA256,
            'signed-runtime-not-original-bfcf-payload')
    review = root / 'source-review'
    require(review.resolve(strict=True) == review and {p.name for p in review.iterdir()} == set(SOURCE_PATHS),
            'exact-source-review-required')
    generated = {
        'BundledNymBuildPins.swift': generator.swift_pins(manifest_raw, contract).encode(),
        'bundled-supply-manifest.json': manifest_raw,
        'bundled-supply-schema.json': (json.dumps(generator.schema(contract), indent=2) + '\n').encode(),
    }
    require(set(receipt['sourceReview']['filesSHA256']) == set(generated), 'receipt-source-set-mismatch')
    for name, raw in generated.items():
        require(checked(reader, review / name, receipt['sourceReview']['filesSHA256'][name], maximum=65536) == raw,
                'source-review-generator-mismatch')
    identity = receipt['codeSignature']
    require(identity['identifier'] == contract['runtimeIdentifier']
            and identity['teamIdentifier'] == contract['runtimeTeamIdentifier']
            and identity['codeDirectoryHash'] == contract['runtimeCDHash']
            and all(identity[k] is True for k in ('developerIDApplicationVerified', 'hardenedRuntime', 'secureTimestampPresent')),
            'receipt-signature-identity-mismatch')
    return receipt_raw, receipt, values, generated, identity


def source_snapshot(source, pins, resources, generated, output, reader):
    """Copy/codec only, not a verifier or a published signed-supply decision."""
    require(set(generated) == set(SOURCE_PATHS), 'exact-generated-source-set-required')
    selected = output / 'source'
    selected_pins = dict(pins)
    for name, pin in pins.items():
        source_name(name)
        before = source / name
        raw = checked(reader, before, pin)
        replacement = next((generated[key] for key, relative in SOURCE_PATHS.items() if relative == name), raw)
        mode = 0o700 if before.stat().st_mode & 0o100 else 0o600
        write_new(selected / name, replacement, 0o400 if name.startswith('evidence/') else mode)
        selected_pins[name] = digest(replacement)
    for name, raw in resources.items():
        write_new(output / 'resources' / name, raw, 0o500 if name == 'nym-socks5-client' else 0o400)
    for name, pin in pins.items():
        checked(reader, source / name, pin)
        checked(reader, selected / name, selected_pins[name])
    selected_generator = load(selected / 'apps/browser/scripts/nym_build_pins.py', 'nym_selected_build_generator')
    selected_generator.check_source_set()
    # The actual production supply reader imports its generator by module name.
    scripts = selected / 'apps/browser/scripts'
    previous = sys.modules.get('nym_build_pins')
    sys.modules['nym_build_pins'] = selected_generator
    try:
        supplier = load(scripts / 'privacy_backend_supply.py', 'nym_selected_production_supply_reader')
        supplied = supplier.read_supply('nym', output / 'resources')
        require({k: v[2] for k, v in supplied.items()} == {k: digest(v) for k, v in resources.items()},
                'normal-build-supply-readback-mismatch')
    finally:
        if previous is None:
            sys.modules.pop('nym_build_pins', None)
        else:
            sys.modules['nym_build_pins'] = previous
    return selected_pins


def normal_build_command(base, source, output):
    """Do not execute or retain the producer machine's absolute command paths."""
    original = base['build']
    argv = original['argv']
    require(type(argv) is list and len(argv) >= 4 and argv[0] == '/bin/bash'
            and argv[1] == str(Path(original['cwd']) / 'scripts/build-macos-app.sh')
            and argv[2] == '--build-candidate' and argv.count('--nym-supply') == 1,
            'unsupported-normal-build-entry')
    # Only this fixed relative script, already checked against the manifest, is
    # used. Every host path and optional argument in the original argv is discarded.
    script = source / 'apps/browser/scripts/build-macos-app.sh'
    return {'cwd': str(script.parent.parent),
            'argv': ['/bin/bash', str(script), '--prepare-reviewed-inputs', str(output / 'normal-build')]}


def prepare(base_manifest, base_pin, intake_root, receipt_pin, output, frozen_source=None):
    intake = intake_module()
    reader = intake.shared_reader()
    require((intake_root / 'RESULT.json').is_file(), 'original-signed-intake-receipt-not-supplied')
    require(type(receipt_pin) is str and re.fullmatch('[a-f0-9]{64}', receipt_pin) is not None,
            'reviewed-intake-receipt-pin-required')
    base_raw = checked(reader, base_manifest, base_pin)
    base = intake.unique_json(base_raw)
    source = frozen_source if frozen_source is not None else base_manifest.parent / 'source'
    require(source.resolve(strict=True) == source and source.is_dir(), 'canonical-frozen-source-required')
    pins = base['fileSHA256']
    require(type(pins) is dict and pins and all(name in pins for name in SOURCE_PATHS.values()),
            'incomplete-frozen-source-contract')
    for name, pin in pins.items():
        checked(reader, source / source_name(name), pin)
    generator = load(source / 'apps/browser/scripts/nym_build_pins.py', 'nym_selected_frozen_generator')
    receipt_raw, receipt, resources, generated, identity = validate_intake(
        intake, reader, intake_root, receipt_pin, generator)
    # Metadata from the intake is not a signature verifier. Recheck the exact
    # retained Mach-O bytes using the existing strict Developer ID implementation.
    evidence = output / 'evidence'
    evidence.mkdir(mode=0o700)
    with tempfile.TemporaryDirectory(prefix='signature-', dir=evidence) as directory:
        candidate = Path(directory) / 'nym-socks5-client'
        write_new(candidate, resources['nym-socks5-client'], 0o500)
        actual = intake.checked_signature(candidate, identity['teamIdentifier'], identity['identifier'], evidence)
        require(actual == identity and candidate.read_bytes() == resources['nym-socks5-client'],
                'current-signature-verification-mismatch')
    selected_pins = source_snapshot(source, pins, resources, generated, output, reader)
    # Revalidate original inputs after copy; no output is published as ready on drift.
    checked(reader, base_manifest, base_pin)
    require(checked(reader, intake_root / 'RESULT.json', receipt_pin) == receipt_raw, 'intake-receipt-changed')
    validate_intake(intake, reader, intake_root, receipt_pin, generator)
    selected = output / 'source'
    scripts = selected / 'apps/browser/scripts'
    # A Developer ID runtime must not be placed in the ad-hoc QA candidate and
    # called accepted: BundledNymSupply requires the app's Team to match it.
    # Export the actual Browser/gate first, then use the original formal signer.
    build = normal_build_command(base, selected, output)
    selection = {
        'schema': 'YNX_NYM_NORMAL_BUILD_SELECTION_V1', 'status': 'READY_FOR_ORIGINAL_NORMAL_BUILD_NOT_BUILT',
        'baseManifest': {'path': str(base_manifest), 'sha256': base_pin},
        'intakeReceipt': {'path': str(intake_root / 'RESULT.json'), 'sha256': receipt_pin},
        'fileSHA256': selected_pins, 'selectedSourcePaths': SOURCE_PATHS,
        'resourcesSHA256': {name: digest(raw) for name, raw in resources.items()},
        'build': build,
        'formalAssembly': {
            'script': str(scripts / 'package-macos-reviewed.py'), 'command': 'assemble',
            'supplyArguments': ['--nym-supply', str(output / 'resources')],
            'binary': str(output / 'normal-build/inputs/YNXBrowserNative'),
            'spawnGateHelper': str(output / 'normal-build/inputs/YNXBackendStartGate'),
            'requiredApplicationTeam': identity['teamIdentifier'],
            'stillRequired': ['original-signer identity SHA1 and actual compiled Browser/gate SHA256',
                              'approved same-Team filter host/provider and its actual SHA256',
                              'reviewed proof origin/response binding for the normal proof step'],
            'adHocPackageAccepted': False, 'otherRouteSupplySelected': False,
        },
        'normalSourceContractReadback': True, 'normalSupplyReadback': True,
        'currentSignatureVerified': True, 'runtimeExecuted': False, 'compiled': False,
        'productionEligibility': False, 'installed': False, 'activated': False,
    }
    write_new(output / 'BUILD-SELECTION.json', encode(selection))
    return {'schema': 'YNX_NYM_NORMAL_BUILD_PREPARATION_V1', 'status': selection['status'],
            'selection': {'path': str(output / 'BUILD-SELECTION.json'), 'sha256': digest(encode(selection))},
            'build': selection['build'], 'productionEligibility': False, 'runtimeExecuted': False, 'compiled': False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base-manifest', type=Path, required=True)
    parser.add_argument('--base-manifest-sha256', required=True)
    parser.add_argument('--frozen-source', type=Path, help='Explicit relocated source/ root, e.g. sibling of evidence/; all relative file pins remain required')
    parser.add_argument('--signed-intake', type=Path, required=True)
    parser.add_argument('--intake-receipt-sha256', help='Required external reviewed pin when the signed intake receipt exists')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    output = args.output.absolute()
    require(output.parent.resolve(strict=True) == output.parent and not output.exists() and not output.is_symlink(),
            'fresh-canonical-output-required')
    require(not output.is_relative_to(args.base_manifest.absolute().parent)
            and not output.is_relative_to(args.signed_intake.absolute())
            and (args.frozen_source is None or not output.is_relative_to(args.frozen_source.absolute())),
            'output-must-not-alter-input-tree')
    output.mkdir(mode=0o700)
    try:
        result = prepare(args.base_manifest.absolute(), args.base_manifest_sha256,
                         args.signed_intake.absolute(), args.intake_receipt_sha256, output,
                         args.frozen_source.absolute() if args.frozen_source else None)
        code = 0
    except (ValueError, TypeError, KeyError, OSError, RecursionError) as error:
        reason = str(error) if type(error) is ValueError and re.fullmatch('[a-z-]{1,100}', str(error)) else 'input-or-system-verification-rejected'
        result = {'schema': 'YNX_NYM_NORMAL_BUILD_PREPARATION_V1', 'status': 'REJECTED', 'firstCause': reason,
                  'compiled': False, 'runtimeExecuted': False, 'productionEligibility': False}
        code = 2
    write_new(output / 'RESULT.json', encode(result))
    print(json.dumps(result, sort_keys=True))
    return code


if __name__ == '__main__':
    raise SystemExit(main())
