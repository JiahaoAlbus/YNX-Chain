#!/usr/bin/env python3
"""Package launcher metadata/tools only; never copy or archive a VM/profile disk."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import tarfile

from common import FILES, HASH, VERSION, atomic_json, check_qcow, copy_verified, digest, read_json

HERE = Path(__file__).resolve().parent
SUPPORT_FILES = ('package.py', 'tests/test_linux_host.py', 'tests/fixtures/host_link.py')
PROFILE_SHA = '8fef20aeef87467e67b710fcbc3476300db4dbca6a7f742962e46b78497b1c9b'


def prepare(resources, output, expected_image, expected_record, version):
    if not VERSION.fullmatch(version) or not HASH.fullmatch(expected_image):
        raise ValueError('Exact version and image pin required')
    if digest(resources / 'Build.json') != expected_record:
        raise ValueError('Mac source record changed')
    original = read_json(resources / 'Build.json')
    if (digest(resources / 'Build.json') != expected_record or
            original.get('imageSHA256') != expected_image or original.get('templateSHA256') != PROFILE_SHA
            or not HASH.fullmatch(str(original.get('applicationDebSHA256', '')))):
        raise ValueError('Original image/guest/template provenance mismatch')
    # Streaming, read-only checks. No large output or disk copy.
    if digest(resources / 'Browser.qcow2') != expected_image or digest(resources / 'EmptyProfiles.qcow2') != PROFILE_SHA:
        raise ValueError('Actual disk identity mismatch')
    return emit(output, version, expected_image, expected_record, original['guest'],
                original['applicationDebSHA256'], original['launcher'])


def from_sealed(image_dir, deb, template, output, version, expected_record, expected_image,
                expected_deb, qemu_img):
    """Read the actual vm/image.py output. No Mac executable or intermediate disk copy."""
    match = re.fullmatch(r'ynx-browser-guest_0\.4\.3\+linux([1-9][0-9]*\.[0-9]+)_arm64\.deb', deb.name)
    if (not match or not re.fullmatch(re.escape(match[1]) + r'\.[1-9][0-9]*\.[1-9][0-9]*', version)
            or not all(HASH.fullmatch(h) for h in (expected_record, expected_image, expected_deb))):
        raise ValueError('Expected matching guest, release and SHA-256 inputs')
    record = image_dir / 'image.json'
    image = image_dir / 'image.qcow2'
    if digest(record) != expected_record:
        raise ValueError('Sealed image receipt digest mismatch')
    data = read_json(record)
    info = data.get('info', {})
    special = info.get('format-specific', {}).get('data', {})
    if (digest(record) != expected_record or data.get('imageSHA256') != expected_image
            or data.get('debSHA256') != expected_deb or info.get('format') != 'qcow2'
            or info.get('dirty-flag') or info.get('encrypted') or any('backing' in key for key in info)
            or special.get('corrupt') or special.get('data-file') or special.get('encrypt')
            or info.get('virtual-size') != 12 * 1024**3):
        raise ValueError('Sealed image receipt does not match this guest')
    # Do not use any path or command supplied by the receipt.
    if digest(deb) != expected_deb or digest(image) != expected_image or digest(template) != PROFILE_SHA:
        raise ValueError('Sealed guest inputs changed')
    if check_qcow(image, qemu_img)['virtual-size'] != info['virtual-size']:
        raise ValueError('Guest capacity mismatch')
    check_qcow(template, qemu_img)
    return emit(output, version, expected_image, expected_record, match[1], expected_deb)


def emit(output, version, expected_image, expected_record, guest, deb_sha, mac_launcher=None):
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
        'guestArchitecture': 'aarch64', 'guest': guest,
        'imageSHA256': expected_image, 'templateSHA256': PROFILE_SHA,
        'applicationDebSHA256': deb_sha,
        'sourceBuildRecordSHA256': expected_record,
        'files': pins, 'supportFiles': support_pins, 'distribution': 'independent Linux host QA; no signing or boot acceptance',
        'externalFiles': {'Browser.qcow2': expected_image, 'EmptyProfiles.qcow2': PROFILE_SHA},
        'runtimeAcceptance': {'linuxArm64KVM': 'NOT TESTED', 'linuxX86_64TCG': 'NOT TESTED'}}
    if mac_launcher is None:
        metadata['sourceRecordType'] = 'ynx-sealed-image-v1'
    else:
        metadata['originalMacLauncher'] = mac_launcher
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
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--mac-resources', type=Path)
    source.add_argument('--sealed-image', type=Path)
    parser.add_argument('--guest-deb', type=Path)
    parser.add_argument('--guest-deb-sha256')
    parser.add_argument('--template', type=Path)
    parser.add_argument('--source-record-sha256', required=True)
    parser.add_argument('--image-sha256', required=True)
    parser.add_argument('--version', default='81.10.1.1')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    extra = (args.guest_deb, args.guest_deb_sha256, args.template)
    if args.sealed_image is not None:
        tool = shutil.which('qemu-img')
        if not all(extra) or not tool:
            parser.error('Sealed input needs --guest-deb, --guest-deb-sha256, --template and qemu-img')
        result = from_sealed(args.sealed_image, args.guest_deb, args.template, args.output, args.version,
                             args.source_record_sha256, args.image_sha256, args.guest_deb_sha256, tool)
    else:
        if any(extra):
            parser.error('Do not mix sealed guest inputs with Mac resources')
        result = prepare(args.mac_resources, args.output, args.image_sha256,
                         args.source_record_sha256, args.version)
    print(json.dumps(result, indent=2))


if __name__ == '__main__':
    main()
