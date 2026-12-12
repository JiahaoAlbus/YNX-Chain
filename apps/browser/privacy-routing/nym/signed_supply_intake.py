#!/usr/bin/env python3
"""Receive an original-owner signed bfcf normal successor; never sign or execute it.

Only fixed pre-sign source/build payload plus a separately pre-reviewed post-sign
hash/Team/identifier may be staged. Output is source/identity provenance, not route
qualification, Apple approval, installation, activation, or a compiled-pin override.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

sys.dont_write_bytecode = True

PRESIGN_SHA256 = '4f3f55a8c1819daef0e7a29f0cf2d5fee5e84b2bcf2862cfbfa524a8db79a070'
RUNTIME_SHA256 = 'bfcf8838bf48e452917d543554c5366c750c10ccd4bd2619b5d038a10bf0a928'
RUNTIME_BYTES = 22476176
TREE_SHA256 = 'a48996f92bf421b14a7f5cbab12fbd37b9bc301f8365e02063b9aaed210f3e66'
BASE_TREE_SHA256 = '6fa745da878e62eff74d079febaf5af1e9ca172546272c5c3ea37e294a183af6'
LOCK_SHA256 = '29275bf9e41f6d6acad87f4737b5640e89ada39e0d7752a9211d04fec7871558'
ARCHIVE_SHA256 = 'a8f1d3f61247487feedbb8a4408e123ab2198091ac36829be598a2ab8e342485'
COMMIT = 'f92749c5f45bf1fdaacb824f9796bca2d641c6f9'
TOR_READER_SHA256 = 'c104ad893876779185272f5230d2bf9ab593d575d655d3b8eceb4a3fb5d592d5'
PAYLOAD = {
    'nym-socks5-client': (RUNTIME_SHA256, RUNTIME_BYTES),
    'source-manifest.json': ('2ac15c8759b7935721a9901d969bbcc04520ba7d83d088a55c15d2a16c8145ac', 1106707),
    'normal-directory-progress-from-9cf032.patch': ('bd7e793d89ad0beb0647be9de00be1e147ae462229a3a7fe9be1258502aae761', 13396),
    'candidate-inputs.json': ('0f7ed0441bed73514fd117d8ef5772b694bf28a9a7182307790374ac55379c60', 2483),
    'original-build-receipt.json': ('4d9172c1d079335b014c13d5147e1dfdebd20f19a6d4bb07ce7c9f5dc8fc46b7', 24326),
    'independent-verify-receipt.json': ('e0bfc2537a8a33e0941c9c121d426e8e2a3b8567156ac18ab93fed50aba65646', 8957),
    'base-overlay.patch': ('382895ca68660776a0d92ad99e448c4289c8234e8075d24fb4c199cdbb6e69a3', 78026),
    'LICENSE.Apache-2.0.txt': ('c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4', 11357),
}
RESOURCE_NAMES = frozenset({'manifest.json', 'nym-socks5-client', 'recovery-overlay-pin.json',
    'resume-unconfigured.patch', 'successor.patch', 'build-receipt.json', 'LICENSE.Apache-2.0.txt'})
DEVELOPER_ID = ('anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] '
                'and certificate leaf[field.1.2.840.113635.100.6.1.13]')


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def shared_reader():
    # Reuse the exact conservative implementation, not a similarly named replacement.
    path = Path(__file__).resolve().parents[1] / 'tor/signed_supply_intake.py'
    require(path.is_file() and not path.is_symlink() and digest(path.read_bytes()) == TOR_READER_SHA256,
            'shared-tor-intake-source-pin-mismatch')
    spec = importlib.util.spec_from_file_location('ynx_nym_original_signed_reader', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def unique_json(raw):
    def unique(items):
        output = {}
        for key, value in items:
            require(key not in output, 'duplicate-json-key')
            output[key] = value
        return output
    def invalid_constant(_):
        raise ValueError('nonfinite-json-number')
    value = json.loads(raw, object_pairs_hook=unique, parse_constant=invalid_constant)
    require(type(value) is dict, 'json-root-must-be-dictionary')
    return value


def encoded(value):
    return (json.dumps(value, sort_keys=True, indent=2, ensure_ascii=True) + '\n').encode()


def validate_expectations(team, identifier, signed_sha):
    require(type(team) is str and re.fullmatch('[A-Z0-9]{10}', team) is not None, 'exact-reviewed-team-required')
    require(type(identifier) is str and re.fullmatch('[A-Za-z0-9_.-]{1,200}', identifier) is not None,
            'exact-reviewed-identifier-required')
    require(type(signed_sha) is str and re.fullmatch('[a-f0-9]{64}', signed_sha) is not None,
            'exact-reviewed-post-sign-sha256-required')


def original_inputs(original, candidate, candidate_sha, payload_directory):
    reader = shared_reader()
    require(candidate_sha == PRESIGN_SHA256, 'unreviewed-presign-candidate-pin')
    raw_candidate = reader.read_executable(candidate, maximum=65536, require_executable=False)
    require(digest(raw_candidate) == PRESIGN_SHA256, 'presign-candidate-byte-mismatch')
    metadata = unique_json(raw_candidate)
    require(metadata['schema'] == 'YNX_NYM_NORMAL_PRESIGN_CANDIDATE_V1'
            and metadata['stage'] == 'PRESIGN_HANDOFF_ONLY' and metadata['QAFeature'] is False
            and metadata['preSignExecutableSHA256'] == RUNTIME_SHA256
            and metadata['sourceTreeSHA256'] == TREE_SHA256 and metadata['CargoLockSHA256'] == LOCK_SHA256
            and metadata['upstreamCommit'] == COMMIT and metadata['clientVersion'] == '1.1.88'
            and metadata['runtimeContract'] == 'ynx-protected-numeric-v2', 'presign-candidate-contract-mismatch')
    require(set(metadata['files']) == set(PAYLOAD), 'presign-payload-set-mismatch')
    payload = {}
    for name, (expected, count) in PAYLOAD.items():
        require(metadata['files'][name] == {'SHA256': expected, 'bytes': count}, 'presign-payload-pin-mismatch')
        value = reader.read_executable(Path(payload_directory) / name,
            maximum=64 * 1024 * 1024 if name == 'nym-socks5-client' else 2 * 1024 * 1024,
            require_executable=name == 'nym-socks5-client')
        require(len(value) == count and digest(value) == expected, 'original-payload-byte-mismatch:' + name)
        payload[name] = value
    before = reader.read_executable(original)
    require(before == payload['nym-socks5-client'], 'original-executable-not-fixed-bfcf')
    inputs = unique_json(payload['candidate-inputs.json'])
    require(inputs['schema'] == 'P05_NYM_NORMAL_DIRECTORY_PROGRESS_SUCCESSOR_V1'
            and inputs['state'] == 'EXACT_SOURCE_INPUT_VERIFIED'
            and inputs['successorSourceTreeSHA256'] == TREE_SHA256
            and inputs['sourceFileCount'] == 6612 and type(inputs['sourceFileCount']) is int
            and inputs['baseSourceTreeSHA256'] == BASE_TREE_SHA256
            and inputs['upstreamCommit'] == COMMIT and inputs['cargoLockSHA256'] == LOCK_SHA256
            and inputs['directPatchSHA256'] == PAYLOAD['normal-directory-progress-from-9cf032.patch'][0]
            and inputs['baseOverlayPatchSHA256'] == PAYLOAD['base-overlay.patch'][0], 'candidate-inputs-mismatch')
    manifest = unique_json(payload['source-manifest.json'])
    require(len(manifest) == 6612 and manifest['Cargo.lock']['sha256'] == LOCK_SHA256, 'candidate-source-manifest-mismatch')
    require(digest(json.dumps(manifest, sort_keys=True, separators=(',', ':')).encode()) == TREE_SHA256,
            'candidate-source-tree-pin-mismatch')
    require(set(inputs['files']) == {'clients/socks5/src/commands/directory_diagnostics.rs',
        'clients/socks5/src/commands/reviewed.rs', 'common/http-api-client/src/reviewed_network.rs'}, 'candidate-changed-leaf-set-mismatch')
    require(all(set(row) == {'before', 'after'} and manifest[name]['sha256'] == row['after']
                for name, row in inputs['files'].items()), 'candidate-changed-leaf-pin-mismatch')
    return reader, raw_candidate, payload, inputs


def signature_metadata(text, team, identifier):
    # Supplementary metadata is read only after system codesign succeeds with its
    # Developer ID certificate requirement. No Authority string grants trust itself.
    fields = {}
    for line in text.splitlines():
        if '=' not in line:
            continue
        key, value = line.split('=', 1)
        if key in {'Identifier', 'TeamIdentifier', 'CDHash', 'Timestamp', 'Signature'}:
            require(key not in fields, 'ambiguous-signature-metadata')
            fields[key] = value
    require(fields.get('Identifier') == identifier and fields.get('TeamIdentifier') == team
            and fields.get('Signature') != 'adhoc'
            and re.fullmatch('[a-f0-9]{40}', fields.get('CDHash', '')) is not None,
            'signature-identity-mismatch')
    require(re.search(r'^CodeDirectory .*flags=0x[0-9a-fA-F]+\([^\n)]*\bruntime\b[^\n)]*\)', text, re.M) is not None,
            'hardened-runtime-required')
    timestamp = fields.get('Timestamp', '').strip()
    require(bool(timestamp) and timestamp.lower() not in {'none', 'not set', 'unavailable'}, 'secure-timestamp-required')
    return {'identifier': identifier, 'teamIdentifier': team, 'codeDirectoryHash': fields['CDHash'],
            'developerIDApplicationVerified': True, 'hardenedRuntime': True, 'secureTimestampPresent': True}


def checked_signature(path, team, identifier, evidence):
    requirement = DEVELOPER_ID + ' and certificate leaf[subject.OU] = "' + team + '" and identifier "' + identifier + '"'
    commands = [
        ['/usr/bin/codesign', '--verify', '--strict', '--all-architectures', '-R=' + requirement, str(path)],
        ['/usr/bin/codesign', '--display', '--verbose=4', str(path)],
    ]
    captured = []
    for index, argv in enumerate(commands):
        stdout, stderr = evidence / ('codesign-%d.stdout' % index), evidence / ('codesign-%d.stderr' % index)
        with stdout.open('xb') as out, stderr.open('xb') as err:
            child = subprocess.Popen(argv, stdout=out, stderr=err)
            timeout = False
            try:
                child.wait(timeout=15)
            except subprocess.TimeoutExpired:
                timeout = True
                child.kill(); child.wait(timeout=3)
        record = {'argv': argv, 'pid': child.pid, 'originalWait': child.returncode, 'reaped': child.poll() is not None,
                  'timedOut': timeout}
        (evidence / ('codesign-%d.json' % index)).write_bytes(encoded(record))
        require(not timeout and child.returncode == 0, 'developer-id-signature-rejected')
        require(stdout.stat().st_size + stderr.stat().st_size <= 65536, 'signature-output-limit')
        captured.append(stderr.read_text())
    return signature_metadata(captured[1], team, identifier)


def clean_metadata(raw):
    require(b'/Users/' not in raw and b'/Volumes/' not in raw and b'-----BEGIN' not in raw,
            'nonpublic-material-in-resource-metadata')


def export_source_review(directory, manifest):
    # This private callee is reached by stage only after genuine codesign succeeds.
    # The generator has no authority role; its output is for the original person's
    # review and a subsequent explicit source change, never a running-app override.
    path = Path(__file__).resolve().parents[2] / 'scripts/nym_build_pins.py'
    require(path.is_file() and not path.is_symlink(), 'source-review-generator-missing')
    before = path.read_bytes()
    spec = importlib.util.spec_from_file_location('ynx_postsign_nym_source_pins', path)
    generator = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(generator)
    require(path.read_bytes() == before, 'source-review-generator-changed')
    generator.export_sources(directory, manifest)
    require(path.read_bytes() == before, 'source-review-generator-changed')
    require({p.name for p in directory.iterdir()} == {'BundledNymBuildPins.swift', 'bundled-supply-manifest.json', 'bundled-supply-schema.json'},
            'source-review-output-set-mismatch')
    require((directory / 'bundled-supply-manifest.json').read_bytes() == manifest, 'source-review-manifest-mismatch')
    require(all(p.is_file() and not p.is_symlink() and p.stat().st_size <= 65536 for p in directory.iterdir()),
            'source-review-output-type-mismatch')
    return {'generatorSHA256': digest(before), 'filesSHA256': {p.name: digest(p.read_bytes()) for p in directory.iterdir()}}


def resources(payload, inputs, after, identity, projection_sha, presign_sha):
    pin = {'schema': 'YNX_NYM_DIRECTORY_PROGRESS_SOURCE_V1', 'baseCommit': COMMIT,
        'sourceTreeSHA256': TREE_SHA256, 'successorLockSHA256': LOCK_SHA256,
        'sourceFiles': 6612, 'files': inputs['files'], 'baseSourceTreeSHA256': BASE_TREE_SHA256,
        'preSignRuntimeSHA256': RUNTIME_SHA256}
    provenance = {'schema': 'YNX_NYM_SIGNED_BUILD_PROVENANCE_V1', 'artifactClass': 'YNX_NYM_OVERLAY_NOT_OFFICIAL_ORIGINAL',
        'preSignCandidateSHA256': presign_sha, 'preSignRuntimeSHA256': RUNTIME_SHA256,
        'postSignRuntimeSHA256': digest(after), 'preSignatureProjectionSHA256': projection_sha,
        'candidateInputsSHA256': PAYLOAD['candidate-inputs.json'][0],
        'sourceManifestSHA256': PAYLOAD['source-manifest.json'][0],
        'originalBuildReceiptSHA256': PAYLOAD['original-build-receipt.json'][0],
        'independentVerifyReceiptSHA256': PAYLOAD['independent-verify-receipt.json'][0],
        'sourceTreeSHA256': TREE_SHA256, 'cargoLockSHA256': LOCK_SHA256,
        'codeSignature': identity, 'runtimeExecutedByIntake': False, 'productionEligibility': False}
    output = {'nym-socks5-client': after, 'recovery-overlay-pin.json': encoded(pin),
        'resume-unconfigured.patch': payload['base-overlay.patch'],
        'successor.patch': payload['normal-directory-progress-from-9cf032.patch'],
        'build-receipt.json': encoded(provenance), 'LICENSE.Apache-2.0.txt': payload['LICENSE.Apache-2.0.txt']}
    manifest = {'schema': 'YNX_BUNDLED_NYM_SUPPLY_V2', 'artifactClass': 'YNX_NYM_OVERLAY_NOT_OFFICIAL_ORIGINAL',
        'runtimeContract': 'ynx-protected-numeric-v2', 'sourceCommit': COMMIT, 'clientVersion': '1.1.88',
        'sourceArchiveSHA256': ARCHIVE_SHA256, 'cargoLockSHA256': LOCK_SHA256, 'sourceTreeSHA256': TREE_SHA256,
        'overlayPinSHA256': digest(output['recovery-overlay-pin.json']),
        'overlayPatchSHA256': digest(output['resume-unconfigured.patch']),
        'buildReceiptSHA256': digest(output['build-receipt.json']),
        'licenseSHA256': digest(output['LICENSE.Apache-2.0.txt']), 'license': 'Apache-2.0',
        'runtimeFile': 'nym-socks5-client', 'runtimeSHA256': digest(after), 'runtimeBytes': len(after),
        'sourceFileCount': 6612, 'successorPatchSHA256': digest(output['successor.patch']),
        'runtimeIdentifier': identity['identifier'], 'runtimeCDHash': identity['codeDirectoryHash'],
        'runtimeTeamIdentifier': identity['teamIdentifier'], 'preSignRuntimeSHA256': RUNTIME_SHA256}
    output['manifest.json'] = encoded(manifest)
    require(set(output) == RESOURCE_NAMES, 'resource-set-mismatch')
    for name, raw in output.items():
        if name != 'nym-socks5-client':
            clean_metadata(raw)
    return output


def stage(original, candidate, candidate_sha, payload_directory, signed, signed_sha, team, identifier, output):
    validate_expectations(team, identifier, signed_sha)
    reader, raw_candidate, payload, inputs = original_inputs(original, candidate, candidate_sha, payload_directory)
    after = reader.read_executable(signed)
    require(digest(after) == signed_sha, 'post-sign-full-byte-pin-mismatch')
    projection = reader.payload_projection(payload['nym-socks5-client'])
    require(reader.payload_projection(after) == projection, 'post-sign-payload-projection-mismatch')
    evidence = output / 'evidence'; evidence.mkdir(mode=0o700)
    # Verify the exact bytes in a private snapshot, not a caller path that may change.
    with tempfile.TemporaryDirectory(prefix='verified-bytes-', dir=evidence) as temporary:
        snapshot = Path(temporary) / 'nym-socks5-client'
        with snapshot.open('xb') as stream:
            stream.write(after)
        snapshot.chmod(0o500)
        identity = checked_signature(snapshot, team, identifier, evidence)
        require(reader.read_executable(snapshot) == after, 'verification-snapshot-changed')
    require(identity['teamIdentifier'] == team and identity['identifier'] == identifier
            and identity['developerIDApplicationVerified'] is True and identity['hardenedRuntime'] is True
            and identity['secureTimestampPresent'] is True, 'verified-signature-summary-mismatch')
    # All source payload files are re-read before commit; changed input cannot acquire
    # a manifest from an earlier observation, even when its pathname is unchanged.
    reader2, candidate2, payload2, inputs2 = original_inputs(original, candidate, candidate_sha, payload_directory)
    require(candidate2 == raw_candidate and payload2 == payload and inputs2 == inputs
            and reader2.read_executable(signed) == after, 'source-input-changed-before-staging')
    values = resources(payload, inputs, after, identity, digest(projection), digest(raw_candidate))
    with tempfile.TemporaryDirectory(prefix='.intake-staging-', dir=output) as temporary:
        transaction = Path(temporary)
        staged = transaction / 'resources'; staged.mkdir(mode=0o700)
        for name, raw in values.items():
            target = staged / name
            with target.open('xb') as stream:
                stream.write(raw)
            target.chmod(0o500 if name == 'nym-socks5-client' else 0o400)
            require(reader.read_executable(target, maximum=64 * 1024 * 1024 if name == 'nym-socks5-client' else 2 * 1024 * 1024,
                require_executable=name == 'nym-socks5-client') == raw, 'staged-resource-byte-mismatch')
        source_review = transaction / 'source-review'
        source_pins = export_source_review(source_review, values['manifest.json'])
        # Keep both outputs unpublished on generator failure, and remove only owned
        # just-published directories if the second rename fails. Never report success
        # while one half is absent or a competing output has been substituted.
        published = []
        try:
            for name in ('source-review', 'resources'):
                target = output / name
                require(not target.exists() and not target.is_symlink(), 'intake-output-already-exists')
                (transaction / name).rename(target)
                info = target.lstat()
                published.append((target, info.st_dev, info.st_ino))
        except BaseException:
            for target, device, inode in reversed(published):
                try:
                    info = target.lstat()
                    if (info.st_dev, info.st_ino) == (device, inode) and not target.is_symlink():
                        shutil.rmtree(target)
                except OSError:
                    pass  # Preserve UNKNOWN; do not remove a replacement or mask first cause.
            raise
    return {'schema': 'YNX_NYM_SIGNED_SUPPLY_INTAKE_V1', 'status': 'SIGNED_BYTES_VERIFIED_STAGED_NOT_ADMITTED',
        'manifestSHA256': digest(values['manifest.json']), 'resources': {name: {'SHA256': digest(raw), 'bytes': len(raw)} for name, raw in values.items()},
        'preSignCandidateSHA256': digest(raw_candidate), 'preSignRuntimeSHA256': RUNTIME_SHA256,
        'signedRuntimeSHA256': signed_sha, 'codeSignature': identity, 'sourceReview': source_pins, 'runtimePinsUpdated': False,
        'runtimeExecuted': False, 'installed': False, 'activated': False, 'qualification': 'NOT_GRANTED'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--original', type=Path, required=True)
    parser.add_argument('--presign-candidate', type=Path, required=True)
    parser.add_argument('--presign-candidate-sha256', required=True)
    parser.add_argument('--payload-directory', type=Path, help='Defaults to original candidate JSON parent; only its fixed eight files are read')
    parser.add_argument('--signed', type=Path, required=True)
    parser.add_argument('--signed-sha256', required=True)
    parser.add_argument('--team-id', required=True)
    parser.add_argument('--identifier', required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    out = args.output.absolute()
    require(out.parent.resolve(strict=True) == out.parent and out.parent.is_dir()
            and not out.exists() and not out.is_symlink(), 'fresh-canonical-output-required')
    out.mkdir(mode=0o700)
    try:
        result = stage(args.original, args.presign_candidate, args.presign_candidate_sha256,
            args.payload_directory or args.presign_candidate.parent, args.signed, args.signed_sha256,
            args.team_id, args.identifier, out)
        code = 0
    except (ValueError, TypeError, KeyError, OSError, RecursionError) as error:
        # Do not serialize arbitrary exception text, input paths, receipts or bytes.
        reason = str(error) if type(error) is ValueError and re.fullmatch('[A-Za-z0-9_.:/-]{1,200}', str(error)) else 'input-or-system-verification-rejected'
        result = {'schema': 'YNX_NYM_SIGNED_SUPPLY_INTAKE_V1', 'status': 'REJECTED', 'firstCause': reason,
            'runtimePinsUpdated': False, 'supplyStaged': False, 'runtimeExecuted': False, 'qualification': 'NOT_GRANTED'}
        code = 2
    (out / 'RESULT.json').write_bytes(encoded(result))
    print(json.dumps(result, sort_keys=True))
    return code


if __name__ == '__main__':
    raise SystemExit(main())
