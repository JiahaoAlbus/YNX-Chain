#!/usr/bin/env python3
"""Nym-specific signed-intake DATA tests and optional real ad-hoc rejection.

Never mocks a signature verifier, signs anything, or executes either vendor input.
Signature-positive staging remains NOT_RUN without original-owner returned bytes.
"""
import argparse
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import time

sys.dont_write_bytecode = True
MODULE = Path(__file__).resolve().parents[1] / 'signed_supply_intake.py'
spec = importlib.util.spec_from_file_location('nym_signed_intake_tests', MODULE)
intake = importlib.util.module_from_spec(spec)
spec.loader.exec_module(intake)


def rejects(action):
    try:
        action()
    except (ValueError, TypeError, OSError, KeyError):
        return True
    return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--actual-presign-candidate', type=Path, help='Optional fixed original bfcf candidate; original binary is used only for real Developer ID rejection')
    args = parser.parse_args()
    out = args.output.absolute(); out.mkdir(mode=0o700, parents=True, exist_ok=False)
    raw_source = MODULE.read_bytes()
    reader = intake.shared_reader()
    metadata = ('Identifier=example.reviewed.nym\nTeamIdentifier=ABCDE12345\nCDHash=' + 'a' * 40
        + '\nCodeDirectory v=20500 size=123 flags=0x10000(runtime) hashes=1+2 location=embedded\n'
        + 'Timestamp=Nov 21, 2026 at 7:00:00 PM\n')
    checks = {}
    checks['reviewedExpectationsAcceptedOnlyAsDATA'] = intake.validate_expectations('ABCDE12345', 'example.reviewed.nym', 'b' * 64) is None
    for key, values in {
        'team': [('INVALID', 'example.reviewed.nym', 'b' * 64)],
        'identifier': [('ABCDE12345', 'id" or true', 'b' * 64)],
        'postSHA': [('ABCDE12345', 'example.reviewed.nym', 'B' * 64)],
    }.items():
        checks['badExpectation-' + key] = all(rejects(lambda v=v: intake.validate_expectations(*v)) for v in values)
    checks['duplicateJSONRefused'] = rejects(lambda: intake.unique_json(b'{"a":1,"a":2}'))
    checks['nonFiniteJSONRefused'] = rejects(lambda: intake.unique_json(b'{"a":NaN}'))
    checks['metadataNotAStandaloneVerifier'] = (intake.signature_metadata(metadata, 'ABCDE12345', 'example.reviewed.nym')['identifier'] == 'example.reviewed.nym')
    for name, changed in {
        'wrongTeam': metadata.replace('TeamIdentifier=ABCDE12345', 'TeamIdentifier=ZZZZZ12345'),
        'wrongIdentifier': metadata.replace('Identifier=example.reviewed.nym', 'Identifier=other.nym'),
        'adHoc': metadata + 'Signature=adhoc\n',
        'missingRuntime': metadata.replace('(runtime)', '(none)'),
        'missingTimestamp': '\n'.join(line for line in metadata.splitlines() if not line.startswith('Timestamp=')),
        'noneTimestamp': metadata.replace('Nov 21, 2026 at 7:00:00 PM', 'none'),
        'duplicateIdentity': metadata + 'Identifier=other.nym\n',
        'invalidCDHash': metadata.replace('CDHash=' + 'a' * 40, 'CDHash=not-a-hash'),
    }.items():
        checks['signatureMetadataRefused-' + name] = rejects(lambda c=changed: intake.signature_metadata(c, 'ABCDE12345', 'example.reviewed.nym'))
    checks['publicMetadataRejectsLocalPaths'] = rejects(lambda: intake.clean_metadata(b'{"path":"/Users/fixture/not-a-real-user"}'))
    # Schema codec only. Explicit DATA identity does not pass stage()/codesign and is
    # not published as a supplier-positive receipt or usable signed resources.
    inputs = {'files': {'clients/socks5/src/commands/reviewed.rs': {'before': 'c' * 64, 'after': 'd' * 64}}}
    payload = {'base-overlay.patch': b'public base patch', 'normal-directory-progress-from-9cf032.patch': b'public successor patch',
               'LICENSE.Apache-2.0.txt': b'public license'}
    identity = {'identifier': 'DATA_ONLY_NOT_VERIFIED', 'teamIdentifier': 'DATA_ONLY', 'codeDirectoryHash': 'a' * 40}
    values = intake.resources(payload, inputs, b'NOT_AN_EXECUTABLE', identity, 'e' * 64, intake.PRESIGN_SHA256)
    manifest = json.loads(values['manifest.json']); pin = json.loads(values['recovery-overlay-pin.json']); receipt = json.loads(values['build-receipt.json'])
    checks['exactSevenResourceNames'] = set(values) == intake.RESOURCE_NAMES
    checks['progressPinExactEightFields'] = set(pin) == {'schema', 'baseCommit', 'sourceTreeSHA256', 'successorLockSHA256', 'sourceFiles', 'files', 'baseSourceTreeSHA256', 'preSignRuntimeSHA256'}
    checks['manifestBindsBothPatchesAndAllProvenance'] = all(manifest[field] == intake.digest(values[name]) for field, name in (
        ('overlayPinSHA256', 'recovery-overlay-pin.json'), ('overlayPatchSHA256', 'resume-unconfigured.patch'),
        ('successorPatchSHA256', 'successor.patch'), ('buildReceiptSHA256', 'build-receipt.json'), ('licenseSHA256', 'LICENSE.Apache-2.0.txt')))
    checks['manifestExactV2PlusFiveFields'] = len(manifest) == 22 and manifest['schema'] == 'YNX_BUNDLED_NYM_SUPPLY_V2' and all(k in manifest for k in ('successorPatchSHA256', 'runtimeIdentifier', 'runtimeCDHash', 'runtimeTeamIdentifier', 'preSignRuntimeSHA256'))
    checks['publicCodecHasNoRawPathsLogsOrApproval'] = all(b'/Users/' not in v and b'/Volumes/' not in v for v in values.values()) and receipt['productionEligibility'] is False and receipt['runtimeExecutedByIntake'] is False
    checks['resourcesDeterministic'] = values == intake.resources(payload, inputs, b'NOT_AN_EXECUTABLE', identity, 'e' * 64, intake.PRESIGN_SHA256)
    actual = {'status': 'NOT_SUPPLIED_NOT_RUN'}
    if args.actual_presign_candidate:
        candidate = args.actual_presign_candidate
        original = candidate.parent / 'nym-socks5-client'
        _, candidate_raw, data, candidate_inputs = intake.original_inputs(original, candidate, intake.PRESIGN_SHA256, candidate.parent)
        projection = reader.payload_projection(data['nym-socks5-client'])
        (out / 'actual-projection.json').write_bytes(intake.encoded({'originalSHA256': intake.RUNTIME_SHA256,
            'projectionSHA256': intake.digest(projection), 'originalBytes': len(data['nym-socks5-client']),
            'presignCandidateSHA256': intake.digest(candidate_raw), 'signedSuccessor': 'NOT_SUPPLIED', 'executed': False}))
        checks['actualFixedBfcfProjectionSupportedWithoutRelaxation'] = intake.digest(projection) == 'e1f22a7be44850edde03b7db6bbae3aa03e65f38a558428cfa03ee64a1e8fd06'
        argv = ['/usr/bin/python3', '-B', str(MODULE), '--original', str(original), '--presign-candidate', str(candidate),
            '--presign-candidate-sha256', intake.PRESIGN_SHA256, '--signed', str(original), '--signed-sha256', intake.RUNTIME_SHA256,
            '--team-id', 'ABCDE12345', '--identifier', 'example.reviewed.nym', '--output', str(out / 'actual-adhoc-rejection')]
        with (out / 'actual-negative.stdout').open('xb') as stdout, (out / 'actual-negative.stderr').open('xb') as stderr:
            started = time.monotonic(); child = subprocess.Popen(argv, stdout=stdout, stderr=stderr)
            timeout = False
            try: child.wait(timeout=35)
            except subprocess.TimeoutExpired:
                timeout = True; child.kill(); child.wait(timeout=3)
        actual = dict(argv=argv, pid=child.pid, originalWait=child.returncode, reaped=child.returncode is not None,
            timeout=timeout, seconds=time.monotonic() - started)
        record_path = out / 'actual-adhoc-rejection/RESULT.json'
        result = json.loads(record_path.read_bytes()) if record_path.exists() else {}
        checks['actualAdhocRefusedNoResourcesNoVendorExecution'] = (not timeout and child.returncode == 2
            and result.get('firstCause') == 'developer-id-signature-rejected'
            and result.get('supplyStaged') is False and result.get('runtimeExecuted') is False
            and not (out / 'actual-adhoc-rejection/resources').exists()
            and not (out / 'actual-adhoc-rejection/source-review').exists())
        # A replacement candidate checksum cannot turn caller DATA into a source issuer.
        checks['unreviewedCandidateHashRefusedBeforeIO'] = rejects(lambda: intake.original_inputs(original, candidate, '0' * 64, candidate.parent))
    drift = MODULE.read_bytes() != raw_source
    passed = all(checks.values()) and not drift
    report = dict(schema='YNX_NYM_SIGNED_INTAKE_CONTROLS_V1', passed=passed, checks=checks, sourceDrift=drift,
        sourceSHA256=hashlib.sha256(raw_source).hexdigest(), testSHA256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        sharedTorSourceSHA256=intake.TOR_READER_SHA256, actual=actual,
        signaturePositive='NOT_RUN_NO_FAKE_SIGNATURE_VERIFIER', outputCodec='DATA_ONLY_NOT_A_STAGED_SUPPLY',
        signing=False, vendorExecuted=False, network=False, runtimePinsUpdated=False)
    (out / 'RESULT.json').write_bytes(intake.encoded(report)); print(json.dumps(dict(passed=passed, checks=len(checks), receipt=str(out / 'RESULT.json'))))
    return 0 if passed else 1


if __name__ == '__main__':
    raise SystemExit(main())
