#!/usr/bin/env python3
"""Build an offline archive from an exact tools release and its two sealed disks.

No recursive directory inclusion, downloading, VM execution or profile access.
The publisher, not this program, supplies the authoritative release.json SHA.
"""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import tarfile

from common import (FILES, HASH, atomic_json, digest, fsync_dir, read_json,
                    regular, validate_release)

HERE = Path(__file__).resolve().parent
SUPPORT = ('package.py', 'tests/test_linux_host.py', 'tests/fixtures/host_link.py')
ENTRIES = ('offline.py', 'ynx-browser', 'OFFLINE.md')


def check_tools(tools, expected_release):
    if not HASH.fullmatch(expected_release) or digest(tools / 'release.json') != expected_release:
        raise ValueError('Tools release metadata identity mismatch')
    for directory in (tools, tools / 'tests', tools / 'tests/fixtures'):
        if directory.is_symlink() or not directory.is_dir():
            raise ValueError('Unexpected tools directory or symbolic link')
    metadata = validate_release(tools)
    if set(metadata.get('supportFiles', {})) != set(SUPPORT):
        raise ValueError('Unsupported tools dependency closure')
    expected_disks = {'Browser.qcow2': metadata['imageSHA256'],
                      'EmptyProfiles.qcow2': metadata['templateSHA256']}
    if metadata.get('externalFiles') != expected_disks:
        raise ValueError('External disk contract mismatch')
    for name in SUPPORT:
        if digest(tools / name) != metadata['supportFiles'][name]:
            raise ValueError('Tools dependency identity mismatch: ' + name)
    return metadata


class HashedReader:
    def __init__(self, stream):
        self.stream = stream
        self.sha = hashlib.sha256()
        self.count = 0

    def read(self, length):
        data = self.stream.read(length)
        self.sha.update(data)
        self.count += len(data)
        return data


def add_verified(tar, source, archive_name, expected, mode):
    before = regular(source)
    fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        opened = os.fstat(stream.fileno())
        if not os.path.samestat(before, opened):
            raise ValueError('Input changed before archive read')
        item = tarfile.TarInfo(archive_name)
        item.size, item.mode, item.mtime = opened.st_size, mode, 0
        item.uid = item.gid = 0
        item.uname = item.gname = ''
        reader = HashedReader(stream)
        tar.addfile(item, reader)
        after = os.fstat(stream.fileno())
        if (reader.sha.hexdigest() != expected or reader.count != opened.st_size
                or (opened.st_size, opened.st_mtime_ns, opened.st_ctime_ns) !=
                   (after.st_size, after.st_mtime_ns, after.st_ctime_ns)):
            raise ValueError('Input content changed or SHA-256 mismatched during archive write')


def prepare(tools, release_sha, image, template, output, gzip=False):
    output = output.absolute()
    if output.exists() or output.is_symlink():
        raise FileExistsError('Output must be a new directory; original results are retained')
    parent = output.parent
    if parent.resolve(strict=True) != parent or parent.is_symlink():
        raise ValueError('Output parent must be an existing canonical directory')
    state = parent.stat()
    if state.st_uid != os.getuid() or state.st_mode & 0o022:
        raise ValueError('Output parent must be owned and not writable by other users')
    metadata = check_tools(tools, release_sha)
    disks = ((image, 'payload/Browser.qcow2', metadata['imageSHA256']),
             (template, 'payload/EmptyProfiles.qcow2', metadata['templateSHA256']))
    for path, name, pin in disks:
        if digest(path) != pin:
            raise ValueError('External disk identity mismatch; nothing archived')
    inputs = [(tools / name, 'tools/' + name, metadata['files'][name]) for name in FILES]
    inputs += [(tools / name, 'tools/' + name, metadata['supportFiles'][name]) for name in SUPPORT]
    inputs += [(tools / 'release.json', 'tools/release.json', release_sha)]
    inputs += [(HERE / name, name, digest(HERE / name)) for name in ENTRIES]
    inputs += list(disks)
    manifest = {'schema': 'ynx-linux-offline-v1', 'version': metadata['version'],
                'releaseSHA256': release_sha, 'files': {name: pin for _, name, pin in inputs},
                'guestArchitecture': 'aarch64', 'profileSchema': 1,
                'runtimeAcceptanceInheritedUnchanged': metadata.get('runtimeAcceptance'),
                'imageValidation': 'Exact publisher pins; existing launcher checks qcow2 on user install',
                'personalProfilesIncluded': False}
    manifest_bytes = (json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True) + '\n').encode()
    root_name = 'YNX-Browser-Linux-Offline-' + metadata['version']
    archive_name = root_name + ('.tar.gz' if gzip else '.tar')
    output.mkdir(mode=0o700)
    partial = output / (archive_name + '.partial')
    try:
        fd = os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(fd, 'wb') as raw:
            with tarfile.open(fileobj=raw, mode='w:gz' if gzip else 'w', format=tarfile.PAX_FORMAT) as tar:
                for name in ('', 'tools', 'tools/tests', 'tools/tests/fixtures', 'payload'):
                    directory = tarfile.TarInfo(root_name + ('/' + name if name else ''))
                    directory.type, directory.mode, directory.mtime = tarfile.DIRTYPE, 0o700, 0
                    tar.addfile(directory)
                for source, name, pin in inputs:
                    mode = 0o555 if name in ('ynx-browser', 'offline.py', 'tools/launcher.py') else 0o444
                    add_verified(tar, source, root_name + '/' + name, pin, mode)
                item = tarfile.TarInfo(root_name + '/OFFLINE.json')
                item.size, item.mode, item.mtime = len(manifest_bytes), 0o444, 0
                tar.addfile(item, io.BytesIO(manifest_bytes))
            raw.flush()
            os.fsync(raw.fileno())
        pin = digest(partial)
        receipt = {'schema': 'ynx-linux-offline-package-v1', 'archive': archive_name,
                   'archiveSHA256': pin, 'bytes': partial.stat().st_size,
                   'offlineManifestSHA256': hashlib.sha256(manifest_bytes).hexdigest(),
                   'toolReleaseSHA256': release_sha, 'guestVersion': metadata.get('guest'),
                   'imageSHA256': metadata['imageSHA256'], 'templateSHA256': metadata['templateSHA256'],
                   'runtimeAcceptanceInheritedUnchanged': metadata.get('runtimeAcceptance'),
                   'assembledNotBootTested': True, 'personalProfilesIncluded': False,
                   'compression': 'gzip' if gzip else 'none'}
        atomic_json(output / 'PACKAGE.json', receipt)
        os.link(partial, output / archive_name)
        partial.unlink()
        fsync_dir(output)
        return receipt
    except BaseException as error:
        try:
            atomic_json(output / 'FAILED.json', {'status': 'FAILED_NOT_DELIVERABLE',
                        'errorCategory': type(error).__name__, 'partialRetained': partial.exists()})
        except OSError:
            pass  # Preserve the producer's first exception even when its volume is full.
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tools', type=Path, required=True)
    parser.add_argument('--release-sha256', required=True)
    parser.add_argument('--image', type=Path, required=True)
    parser.add_argument('--template', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--gzip', action='store_true', help='Optional compression; default tar avoids recompressing qcow2')
    args = parser.parse_args()
    os.umask(0o077)
    result = prepare(args.tools.absolute(), args.release_sha256, args.image.absolute(),
                     args.template.absolute(), args.output.absolute(), args.gzip)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
