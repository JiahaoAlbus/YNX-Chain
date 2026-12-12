#!/usr/bin/python3
"""Relocatable original-owner Nym input check and genuine signed-return intake.

Never signs, executes the client, changes build pins, or grants route authority.
"""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys

sys.dont_write_bytecode = True
PINS = {'apps/browser/privacy-routing/nym/signed_supply_intake.py': '75baeb5e587253516502e0709eea53bd7764f26204d3e8fbe5a6922bf18ce27c', 'apps/browser/privacy-routing/tor/signed_supply_intake.py': 'c104ad893876779185272f5230d2bf9ab593d575d655d3b8eceb4a3fb5d592d5', 'apps/browser/scripts/nym_build_pins.py': '98a6d185e95219588e315e68209b4e611fa67c3ffbab78dded4e647f960155a0'}


def require(value, reason):
    if not value:
        raise ValueError(reason)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('verify-inputs', help='Read exact pre-sign payloads only')
    receive = commands.add_parser('receive-signed', help='Verify an actual reviewed Developer ID return')
    for option in ('signed', 'signed-sha256', 'team-id', 'identifier', 'output'):
        receive.add_argument('--' + option, required=True)
    args = parser.parse_args()
    root = Path(__file__).absolute().parent
    require(root.resolve(strict=True) == root, 'bundle-path-must-be-canonical')
    for relative, expected in PINS.items():
        path = root / relative
        require(path.resolve(strict=True) == path and path.is_file(), 'tool-path-rejected')
        require(hashlib.sha256(path.read_bytes()).hexdigest() == expected, 'tool-source-pin-mismatch')
    intake_path = root / 'apps/browser/privacy-routing/nym/signed_supply_intake.py'
    specification = importlib.util.spec_from_file_location('original_nym_signed_intake', intake_path)
    intake = importlib.util.module_from_spec(specification)
    specification.loader.exec_module(intake)
    payload = root / 'PRESIGN'
    reader, candidate, values, _ = intake.original_inputs(
        payload / 'nym-socks5-client', payload / 'PRESIGN-CANDIDATE.json',
        intake.PRESIGN_SHA256, payload,
    )
    require({path.name for path in payload.iterdir()} == set(intake.PAYLOAD) | {'PRESIGN-CANDIDATE.json'},
            'presign-file-set-mismatch')
    if args.command == 'verify-inputs':
        projection = reader.payload_projection(values['nym-socks5-client'])
        print(json.dumps({
            'status': 'EXACT_PRESIGN_INPUTS_VERIFIED_NOT_SIGNED_OR_ADMITTED',
            'preSignRuntimeSHA256': intake.RUNTIME_SHA256,
            'preSignCandidateSHA256': hashlib.sha256(candidate).hexdigest(),
            'projectionSHA256': hashlib.sha256(projection).hexdigest(),
            'payloadFiles': len(values), 'toolFiles': len(PINS),
            'network': False, 'clientExecuted': False, 'qualification': 'NOT_GRANTED',
        }, sort_keys=True))
        return 0
    # These values must describe a real original-owner return independently reviewed
    # by that owner. Neither this entry point nor caller parameters grant approval.
    argv = [sys.executable, '-I', '-B', str(intake_path),
            '--original', str(payload / 'nym-socks5-client'),
            '--presign-candidate', str(payload / 'PRESIGN-CANDIDATE.json'),
            '--presign-candidate-sha256', intake.PRESIGN_SHA256,
            '--payload-directory', str(payload),
            '--signed', args.signed, '--signed-sha256', args.signed_sha256,
            '--team-id', args.team_id, '--identifier', args.identifier,
            '--output', args.output]
    os.execve(sys.executable, argv, dict(os.environ, PYTHONDONTWRITEBYTECODE='1'))


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (OSError, ValueError, TypeError, KeyError) as error:
        # No arbitrary paths, payloads, signatures or personal data in output.
        reason = str(error) if type(error) is ValueError and str(error).replace('-', '').isalnum() else 'input-check-failed'
        print(json.dumps({'status': 'REJECTED', 'reason': reason, 'qualification': 'NOT_GRANTED'}))
        raise SystemExit(2)
