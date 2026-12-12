#!/usr/bin/env python3
"""Offline signing-transition DATA controls; never signs or executes a Tor binary."""
import argparse
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import struct
from unittest.mock import patch

MODULE = Path(__file__).resolve().parents[1] / 'signed_supply_intake.py'
spec = importlib.util.spec_from_file_location('signed_supply_intake_under_test', MODULE)
intake = importlib.util.module_from_spec(spec)
spec.loader.exec_module(intake)


def macho(payload=b'original-executable-code', signature=b'signature-a'):
    offset = 192
    # An inert thin Mach-O DATA fixture. It is never executed or represented as signed.
    header = struct.pack('<8I', 0xfeedfacf, 0x100000c, 0, 2, 2, 88, 0, 0)
    file_size = offset + len(signature) - 120
    linkedit = struct.pack('<II16sQQQQiiII', 0x19, 72, b'__LINKEDIT', 0x100000000,
                           (file_size + 4095) // 4096 * 4096, 120, file_size, 1, 1, 0, 0)
    sig = struct.pack('<4I', 0x1d, 16, offset, len(signature))
    prefix = (header + linkedit + sig + payload).ljust(offset, b'\0')
    return prefix + signature


def rejects(action):
    try:
        action()
    except (ValueError, TypeError):
        return True
    return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--original-supply', type=Path, help='Optional read-only actual fixed artifacts; no signature assessment')
    args = parser.parse_args()
    out = args.output.resolve(); out.mkdir(parents=True, mode=0o700, exist_ok=False)
    old = macho(); new = macho(signature=b'a-new-signature-with-public-certificate-chain')
    checks = {}
    checks['onlySignatureBlobAndExplicitSizeFieldsMayDiffer'] = intake.payload_projection(old) == intake.payload_projection(new)
    checks['executablePayloadMutationRefused'] = rejects(lambda: same(old, macho(payload=b'changed-executable-code')))
    changed = bytearray(new); changed[24] ^= 1
    checks['otherLoadMetadataMutationRefused'] = rejects(lambda: same(old, changed))
    changed = bytearray(new); struct.pack_into('<I', changed, 112, 193)
    checks['signatureRelocationRefused'] = rejects(lambda: intake.payload_projection(changed))
    checks['truncatedSignatureRefused'] = rejects(lambda: intake.payload_projection(new[:-1]))
    changed = bytearray(new); struct.pack_into('<Q', changed, 64, 1 << 48)
    checks['arbitraryLinkeditVMGrowthRefused'] = rejects(lambda: intake.payload_projection(changed))
    changed = bytearray(new); struct.pack_into('<I', changed, 4, 0x1000007)
    checks['differentArchitectureRefused'] = rejects(lambda: intake.payload_projection(changed))
    checks['fatOrMalformedInputRefused'] = rejects(lambda: intake.payload_projection(bytes(128)))

    original = out / 'original'; signed = out / 'signed'
    original.mkdir(); signed.mkdir()
    for name in intake.ORIGINALS:
        (original/name).write_bytes(old); (signed/name).write_bytes(new)
        (original/name).chmod(0o500); (signed/name).chmod(0o500)
    original_contract = dict(intake.ORIGINALS)
    fixture_contract = {name: (version, intake.digest(old)) for name, (version, _) in original_contract.items()}
    expectations = dict(reviewedTeamIdentifier='FIXTURE123', executables={name: dict(identifier='example.fixture.'+name, signedSHA256=intake.digest(new)) for name in fixture_contract})
    calls = []
    def fake_signature(path, team, identifier, evidence):
        calls.append((path, team, identifier))
        if path.read_bytes() != new or path.parent.parent != evidence or path.parent.stat().st_mode & 0o077:
            raise AssertionError('verifier did not receive exact private byte snapshot')
        return dict(fixtureOnly=True, teamIdentifier=team, identifier=identifier)
    with patch.dict(intake.ORIGINALS, fixture_contract, clear=True), patch.object(intake, 'checked_signature', fake_signature):
        # This fake is explicitly not a cryptographic signature or a new trust source.
        comparison = out/'comparison'; comparison.mkdir()
        report = intake.inspect_pair(original, signed, expectations, comparison)
        checks['exactPrivateSnapshotsAndNoRuntimeAdmission'] = (len(calls) == 2 and not report['runtimePinsUpdated'] and not report['supplyStaged']
            and report['platformAdmission'] == 'NOT_ASSESSED' and report['qualification'] == 'NOT_GRANTED'
            and not report['callerExpectationsAreAuthority'] and all(not path.exists() for path, _, _ in calls))
        wrong = copy.deepcopy(expectations); wrong['executables']['arti']['signedSHA256'] = '0'*64
        checks['wrongPostSignPinRefusedBeforeSignatureVerifier'] = rejects(lambda: intake.inspect_pair(original, signed, wrong, out/'bad')) and len(calls) == 2
        changed_original = out/'changed-original'; changed_original.mkdir()
        for name in intake.ORIGINALS:
            (changed_original/name).write_bytes(new); (changed_original/name).chmod(0o500)
        checks['wrongOriginalPinRefusedBeforeSignatureVerifier'] = rejects(lambda: intake.inspect_pair(changed_original, signed, expectations, out/'bad')) and len(calls) == 2
        wrong = copy.deepcopy(expectations); wrong['executables']['arti']['identifier'] = 'example" or true'
        checks['requirementInjectionRefusedBeforeVerifier'] = rejects(lambda: intake.inspect_pair(original, signed, wrong, out/'bad')) and len(calls) == 2
        wrong = copy.deepcopy(expectations); wrong['extraAuthority'] = True
        checks['unknownExpectationsRefused'] = rejects(lambda: intake.inspect_pair(original, signed, wrong, out/'bad'))
    checks['originalRuntimePinsNotChanged'] = intake.ORIGINALS == original_contract
    metadata = 'Identifier=example.fixture.arti\nTeamIdentifier=FIXTURE123\nCDHash=' + 'a'*40 + '\n'
    checks['wrongTeamMetadataRefused'] = rejects(lambda: intake.signature_metadata(metadata, 'WRONG12345', 'example.fixture.arti', 'fixture-not-a-verification'))
    checks['wrongIdentifierMetadataRefused'] = rejects(lambda: intake.signature_metadata(metadata, 'FIXTURE123', 'different.identifier', 'fixture-not-a-verification'))
    checks['adHocMetadataRefused'] = rejects(lambda: intake.signature_metadata(metadata+'Signature=adhoc\n', 'FIXTURE123', 'example.fixture.arti', 'fixture-not-a-verification'))
    manifest = json.loads((Path(__file__).parent/'bundled-tor-manifest-v1.json').read_text())
    checks['fixedOriginalsMatchExistingManifest'] = manifest['artiSHA256'] == original_contract['arti'][1] and manifest['lyrebirdSHA256'] == original_contract['lyrebird'][1]
    fifo = out/'owned-input-fifo'; os.mkfifo(fifo, 0o600)
    checks['fifoRefusedWithoutOpeningWriter'] = rejects(lambda: intake.read_executable(fifo))
    actual = {}
    if args.original_supply:
        for name, (version, expected) in original_contract.items():
            data = intake.read_executable(args.original_supply/name)
            if intake.digest(data) != expected:
                raise ValueError('actual original artifact pin mismatch')
            actual[name] = dict(version=version, originalSHA256=expected, bytes=len(data),
                                projectionSHA256=intake.digest(intake.payload_projection(data)),
                                signatureValidation='NOT_RUN', platformAdmission='NOT_RUN')
    record = dict(passed=all(checks.values()), checks=checks, actualOriginals=actual,
                  sourceSHA256=hashlib.sha256(MODULE.read_bytes()).hexdigest(),
                  testsSHA256=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                  actualSignedSuccessor='NOT_SUPPLIED', controlledSignatureVerifier='FAKE_NO_CRYPTOGRAPHIC_CLAIM',
                  executedInput=False, signing=False, network=False, runtimePinsUpdated=False)
    (out/'RESULT.json').write_text(json.dumps(record, indent=2)+'\n')
    print(json.dumps(checks, sort_keys=True))
    return 0 if record['passed'] else 1


def same(before, after):
    if intake.payload_projection(before) != intake.payload_projection(after):
        raise ValueError('payload changed')


if __name__ == '__main__':
    raise SystemExit(main())
