#!/usr/bin/env python3
"""Package launcher metadata/tools only; never copy or archive a VM/profile disk."""
import argparse
import json
import os
from pathlib import Path
import shutil
import tarfile

from common import FILES, HASH, VERSION, atomic_json, copy_verified, digest, read_json

HERE = Path(__file__).resolve().parent
SUPPORT_FILES = ('package.py', 'tests/test_linux_host.py', 'tests/fixtures/host_link.py')
PROFILE_SHA = '8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b'


def prepare(resources, output, expected_image, expected_record, version):
    if not VERSION.fullmatch(version) or not HASH.fullmatch(expected_image):
        raise ValueError('Exact version and image pin required')
    if digest(resources / 'Build.json') != expected_record:
        raise ValueError('Mac source record changed')
    original = read_json(resources / 'Build.json')
    if (original.get('imageSHA256') != expected_image or original.get('templateSHA256') != PROFILE_SHA
            or not HASH.fullmatch(str(original.get('applicationDebSHA256', '')))):
        raise ValueError('Original image/guest/template provenance mismatch')
    # Streaming, read-only checks. No large output or disk copy.
    if digest(resources / 'Browser.qcow2') != expected_image or digest(resources / 'EmptyProfiles.qcow2') != PROFILE_SHA:
        raise ValueError('Actual disk identity mismatch')
    output.mkdir(mode=0o700, parents=False, exist_ok=False)
    bundle = output / ('YNX-Browser-Linux-Host-' + version)
    bundle.mkdir(mode=0o700)
    pins = {}
    for name in FILES:
        pins[name] = digest(HERE / name)
        copy_verified(HERE / name, bundle / name, pins[name], 0o555 if name == 'launcher.py' else 0o444)
    support_pins = {}
    for name in SUPPORT_FILES:
        target = bundle / name
        target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        support_pins[name] = digest(HERE / name)
        copy_verified(HERE / name, target, support_pins[name])
    metadata = {
        'schema': 'ynx-linux-host-v1', 'version': version, 'profileSchema': 1,
        'guestArchitecture': 'aarch64', 'guest': original.get('guest'),
        'originalMacLauncher': original.get('launcher'),
        'imageSHA256': expected_image, 'templateSHA256': PROFILE_SHA,
        'applicationDebSHA256': original['applicationDebSHA256'],
        'sourceBuildRecordSHA256': expected_record,
        'files': pins, 'supportFiles': support_pins, 'distribution': 'independent Linux host QA; no signing or boot acceptance',
        'externalFiles': {'Browser.qcow2': expected_image, 'EmptyProfiles.qcow2': PROFILE_SHA},
        'runtimeAcceptance': {'linuxArm64KVM': 'NOT TESTED', 'linuxX86_64TCG': 'NOT TESTED'}}
    atomic_json(bundle / 'release.json', metadata)
    archive = output / (bundle.name + '-tools.tar.gz')
    with tarfile.open(archive, 'x:gz', format=tarfile.PAX_FORMAT) as tar:
        for name in (*FILES, *SUPPORT_FILES, 'release.json'):
            tar.add(bundle / name, arcname=bundle.name + '/' + name, recursive=False)
    receipt = {'archive': archive.name, 'archiveSHA256': digest(archive),
               'bytes': archive.stat().st_size, 'releaseSHA256': digest(bundle / 'release.json'),
               'imageSHA256': expected_image, 'templateSHA256': PROFILE_SHA,
               'largeDisksIncluded': False, 'sourceRecordSHA256': expected_record,
               'linuxBoot': 'NOT TESTED'}
    atomic_json(output / 'PACKAGE.json', receipt)
    return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--mac-resources', type=Path, required=True)
    parser.add_argument('--source-record-sha256', required=True)
    parser.add_argument('--image-sha256', required=True)
    parser.add_argument('--version', default='81.10.1.1')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    print(json.dumps(prepare(args.mac_resources, args.output, args.image_sha256,
                             args.source_record_sha256, args.version), indent=2))


if __name__ == '__main__':
    main()
