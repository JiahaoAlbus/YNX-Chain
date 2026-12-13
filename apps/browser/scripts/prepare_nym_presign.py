#!/usr/bin/env python3
"""Build a non-runnable QA inventory of the exact bfcf successor, never a signing artifact.

This creates a new source overlay and private staging directory. It does not sign,
execute the candidate, mutate a checkout, or create any route or proof authority.
The post-sign flow is separate and rejects every manifest produced here.
"""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys

sys.dont_write_bytecode = True
import nym_build_pins as pins

IDENTIFIER = 'nym_socks5_client-2d93f5f5e2100c75'
CDHASH = '8ce7fa5d0c9ac7944cec977ec7c83575748379d7'


def intake():
    path = pins.BROWSER / 'privacy-routing/nym/signed_supply_intake.py'
    spec = importlib.util.spec_from_file_location('ynx_nym_presign_source_reader', path)
    helper = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(helper)
    return helper


def resources(helper, original):
    reader, candidate, files, inputs = helper.original_inputs(
        original/'nym-socks5-client', original/'PRESIGN-CANDIDATE.json',
        helper.PRESIGN_SHA256, original)
    helper.require(helper.RUNTIME_SHA256 == pins.PROGRESS_ORIGINAL, 'runtime pin mismatch')
    pin = dict(schema='YNX_NYM_DIRECTORY_PROGRESS_SOURCE_V1', baseCommit=helper.COMMIT,
               sourceTreeSHA256=helper.TREE_SHA256, successorLockSHA256=helper.LOCK_SHA256,
               sourceFiles=6612, files=inputs['files'], baseSourceTreeSHA256=helper.BASE_TREE_SHA256,
               preSignRuntimeSHA256=helper.RUNTIME_SHA256)
    evidence = dict(schema='YNX_NYM_INACTIVE_PRESIGN_INVENTORY_V1',
                    preSignCandidateSHA256=helper.digest(candidate),
                    preSignRuntimeSHA256=helper.RUNTIME_SHA256, teamSigned=False,
                    runtimeExecutedByIntake=False, productionEligibility=False,
                    payloadSHA256={name: helper.digest(data) for name, data in files.items()})
    supply = {'nym-socks5-client': files['nym-socks5-client'],
              'recovery-overlay-pin.json': helper.encoded(pin),
              'resume-unconfigured.patch': files['base-overlay.patch'],
              'successor.patch': files['normal-directory-progress-from-9cf032.patch'],
              'build-receipt.json': helper.encoded(evidence),
              'LICENSE.Apache-2.0.txt': files['LICENSE.Apache-2.0.txt']}
    manifest = dict(pins.BASE, distribution='presign-inactive',
                    preSignRuntimeSHA256=helper.RUNTIME_SHA256, runtimeIdentifier=IDENTIFIER,
                    runtimeCDHash=CDHASH, sourceFileCount=6612, sourceTreeSHA256=helper.TREE_SHA256,
                    runtimeBytes=helper.RUNTIME_BYTES, successorPatchSHA256=helper.digest(supply['successor.patch']))
    for filename, key in pins.RESOURCE_FIELDS.items():
        manifest[key] = helper.digest(supply[filename])
    supply['manifest.json'] = helper.encoded(manifest)
    helper.require(set(supply) == helper.RESOURCE_NAMES, 'resource-set-mismatch')
    for name, data in supply.items():
        if name != 'nym-socks5-client':
            helper.clean_metadata(data)
    return supply


def stage(original, output):
    helper = intake()
    for area in (original, output.parent):
        helper.require(area.is_absolute() and area.resolve(strict=True) == area and area.is_dir(),
                       'use an absolute directory without symlinks')
    helper.require(output != original and original not in output.parents, 'separate output required')
    supply = resources(helper, original)
    raw = supply['manifest.json']
    data = pins.read_source_contract(raw)
    helper.require(data.get('distribution') == 'presign-inactive', 'inactive pin required')
    output.mkdir(mode=0o700)
    material = output/'supply'
    material.mkdir(mode=0o700)
    for name, data_bytes in supply.items():
        target = material / name
        with target.open('xb') as file:
            file.write(data_bytes)
        target.chmod(0o700 if name == 'nym-socks5-client' else 0o600)
    runtime = material/'nym-socks5-client'
    subprocess.run(['/usr/bin/codesign', '--verify', '--strict', '--all-architectures',
                    f'-R=identifier "{IDENTIFIER}" and cdhash H"{CDHASH}"', str(runtime)],
                   timeout=15, check=True, stdin=subprocess.DEVNULL)
    helper.require(helper.digest(runtime.read_bytes()) == helper.RUNTIME_SHA256, 'runtime changed')
    overlay = output/'sources'
    overlay.mkdir(mode=0o700)
    changes = {pins.CONTRACT: raw, pins.SCHEMA: (json.dumps(pins.schema(data), indent=2)+'\n').encode(),
               pins.SWIFT: pins.swift_pins(raw, data).encode(),
               pins.BROWSER/pins.SUCCESSOR_SOURCE: supply['successor.patch']}
    source_pins = {}
    for path, contents in changes.items():
        relative = path.relative_to(pins.BROWSER)
        dest = overlay / relative
        dest.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        dest.write_bytes(contents)
        source_pins[relative.as_posix()] = helper.digest(contents)
    record = dict(schema='YNX_NYM_INACTIVE_QA_OVERLAY_V1', input=helper.PRESIGN_SHA256,
                  filesSHA256={k: helper.digest(v) for k, v in supply.items()},
                  sourceSHA256=source_pins, backendStarted=False, distribution='presign-inactive')
    (output/'RECEIPT.json').write_bytes(helper.encoded(record))
    return record


if __name__ == '__main__':
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--original', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(stage(args.original, args.output), sort_keys=True))
