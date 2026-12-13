#!/usr/bin/env python3
"""Check raw evidence files referenced by an externally pinned evidence envelope.

Usage:
  python3 verify_observation_files.py --report /canonical/reviewed-envelope.json \
    --report-sha256 <externally-reviewed-raw-file-SHA256> \
    --evidence-directory /canonical/private-evidence

The exclusive evidence directory must be owned by this UID, mode0700, flat, and
contain exactly the referenced files, each named by its lowercase SHA256. Archive
original bytes under those names; do not re-encode or synthesize records. This
tool never creates, renames or changes evidence files. It streams at most64MiB
per file and256MiB in total. Paths must be absolute, canonical and link-free.

This is only an additional file-integrity check. It does NOT verify Ed25519,
canonical Swift encoding, reported outcomes, artifact/device binding, expiry,
installation or qualification. Zero exit means bytes match references, never
route acceptance. The original Swift evidence-intake must independently verify
the original envelope and its actual signature/identity/qualification contract.
Output excludes payloads, paths, URLs, identities and reported outcome strings.
"""
import argparse
import base64
import binascii
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import PurePosixPath
import re
import stat
import sys

SURFACES = frozenset(('dns', 'webRTCIPv4', 'webRTCIPv6', 'webSocket', 'downloads',
                     'ipv6', 'routeLoss', 'quic', 'resources', 'rootAttribution',
                     'providerLoss', 'systemHandoff', 'reconnect', 'sleepWake', 'networkChange'))
REPORT_MAXIMUM = 131072
FILE_MAXIMUM = 64 * 1024 * 1024
TOTAL_MAXIMUM = 256 * 1024 * 1024
HEX = re.compile(r'[a-f0-9]{64}')


class VerificationError(Exception):
    def __init__(self, reason):
        self.reason = reason
        super().__init__(reason)


def require(value, reason):
    if not value:
        raise VerificationError(reason)


def is_digest(value):
    return type(value) is str and HEX.fullmatch(value) is not None


def unique_object(items):
    value = dict(items)
    require(len(items) == len(value), 'duplicate-json-key')
    return value


def json_bytes(raw):
    try:
        return json.loads(raw.decode('utf-8'), object_pairs_hook=unique_object,
                          parse_constant=lambda _value: (_ for _ in ()).throw(VerificationError('nonfinite-json')))
    except (UnicodeError, ValueError, RecursionError):
        raise VerificationError('malformed-json') from None


def exact_keys(value, keys):
    require(type(value) is dict and set(value) == set(keys), 'report-shape-mismatch')


def reference_digests(raw):
    wrapped = json_bytes(raw)
    exact_keys(wrapped, ('schema', 'payload', 'signature'))
    require(wrapped['schema'] == 'P05_ROUTE_EVIDENCE_ENVELOPE_1', 'envelope-schema-mismatch')
    decoded = {}
    for name, maximum in [('payload', 65536), ('signature', 64)]:
        value = wrapped[name]
        require(type(value) is str, 'invalid-base64')
        try:
            data = base64.b64decode(value, validate=True)
        except (ValueError, binascii.Error):
            raise VerificationError('invalid-base64') from None
        require(base64.b64encode(data).decode('ascii') == value and 0 < len(data) <= maximum,
                'invalid-base64')
        decoded[name] = data
    require(len(decoded['signature']) == 64, 'signature-shape-mismatch')
    report = json_bytes(decoded['payload'])
    exact_keys(report, ('schema', 'source', 'deviceBinding', 'binding', 'issuedAt', 'expiresAt', 'checks'))
    require(report['schema'] == 'P05_ROUTE_EVIDENCE_1', 'report-schema-mismatch')
    require(type(report['source']) is str and is_digest(report['deviceBinding']), 'report-field-type-mismatch')
    exact_keys(report['binding'], ('mode', 'team', 'bundleID', 'browserSHA256', 'browserCodeHash',
                                  'helperSHA256', 'providerSHA256', 'osBuild'))
    require(all(type(value) is str for value in report['binding'].values()), 'report-field-type-mismatch')
    require(all(type(report[name]) is int and -(2 ** 63) <= report[name] < 2 ** 63
                for name in ('issuedAt', 'expiresAt')), 'report-field-type-mismatch')
    checks = report['checks']
    require(type(checks) is list and len(checks) == len(SURFACES), 'observation-surface-set-mismatch')
    found = []
    references = []
    causes = 0
    for check in checks:
        exact_keys(check, ('surface', 'result', 'source', 'deviceBinding', 'bindingSHA256',
                           'observationSHA256', 'observedAt', 'firstCause'))
        require(all(type(check[key]) is str for key in ('surface', 'result', 'source')),
                'report-field-type-mismatch')
        require(all(is_digest(check[key]) for key in ('deviceBinding', 'bindingSHA256', 'observationSHA256')),
                'report-field-type-mismatch')
        require(type(check['observedAt']) is int and -(2 ** 63) <= check['observedAt'] < 2 ** 63,
                'report-field-type-mismatch')
        found.append(check['surface'])
        references.append(check['observationSHA256'])
        cause = check['firstCause']
        require(type(cause) is dict and type(cause.get('state')) is str, 'first-cause-shape-mismatch')
        if cause['state'] == 'none':
            exact_keys(cause, ('state',))
        elif cause['state'] == 'resolved':
            exact_keys(cause, ('state', 'recordSHA256', 'resolutionSHA256'))
            require(is_digest(cause['recordSHA256']) and is_digest(cause['resolutionSHA256'])
                    and cause['recordSHA256'] != cause['resolutionSHA256'], 'first-cause-shape-mismatch')
            references.extend((cause['recordSHA256'], cause['resolutionSHA256']))
            causes += 1
        else:
            raise VerificationError('first-cause-not-resolved')
    require(len(set(found)) == len(SURFACES) and set(found) == SURFACES, 'observation-surface-set-mismatch')
    return set(references), causes


def identity(info):
    return info.st_dev, info.st_ino, info.st_mode, info.st_uid


def fingerprint(info):
    return identity(info) + (info.st_nlink, info.st_size, info.st_mtime_ns, info.st_ctime_ns)


def file_flags(directory=False):
    names = ('O_NOFOLLOW', 'O_CLOEXEC', 'O_NONBLOCK') + (('O_DIRECTORY',) if directory else ())
    require(all(hasattr(os, name) for name in names), 'secure-file-api-unavailable')
    flags = os.O_RDONLY
    for name in names:
        flags |= getattr(os, name)
    return flags


class HeldPath:
    def __init__(self, stack, path, directory=False):
        path = os.fspath(path)
        require(type(path) is str and len(os.fsencode(path)) <= 4096 and '\0' not in path,
                'noncanonical-input-path')
        parsed = PurePosixPath(path)
        require(parsed.is_absolute() and str(parsed) == path and '..' not in parsed.parts
                and 1 < len(parsed.parts) <= 64, 'noncanonical-input-path')
        self.anchors = []
        parent = os.open('/', file_flags(directory=True))
        stack.callback(os.close, parent)
        for part in parsed.parts[1:-1]:
            child = os.open(part, file_flags(directory=True), dir_fd=parent)
            stack.callback(os.close, child)
            self.anchors.append((parent, part, child, identity(os.fstat(child))))
            parent = child
        self.parent = parent
        self.name = parsed.parts[-1]
        self.fd = os.open(self.name, file_flags(directory), dir_fd=parent)
        stack.callback(os.close, self.fd)
        self.before = os.fstat(self.fd)
        require((stat.S_ISDIR(self.before.st_mode) if directory else stat.S_ISREG(self.before.st_mode)),
                'unsupported-input-type')
        require(self.before.st_uid == os.geteuid() and not self.before.st_mode & 0o022,
                'unsafe-input-ownership-or-mode')
        if directory:
            require(self.before.st_mode & 0o777 == 0o700, 'evidence-directory-not-exclusive')
        else:
            require(self.before.st_nlink == 1, 'hard-linked-input')
        self.check()

    @classmethod
    def evidence_file(cls, stack, root, name):
        require(is_digest(name), 'invalid-reference-digest')
        value = cls.__new__(cls)
        value.anchors = []
        value.parent = root.fd
        value.name = name
        value.fd = os.open(name, file_flags(), dir_fd=root.fd)
        stack.callback(os.close, value.fd)
        value.before = os.fstat(value.fd)
        require(stat.S_ISREG(value.before.st_mode), 'unsupported-input-type')
        require(value.before.st_uid == os.geteuid() and not value.before.st_mode & 0o022,
                'unsafe-input-ownership-or-mode')
        require(value.before.st_nlink == 1, 'hard-linked-input')
        value.check()
        return value

    def check(self):
        for parent, name, fd, expected in self.anchors:
            require(identity(os.fstat(fd)) == expected
                    and identity(os.stat(name, dir_fd=parent, follow_symlinks=False)) == expected,
                    'input-path-identity-changed')
        require(fingerprint(os.fstat(self.fd)) == fingerprint(self.before)
                and fingerprint(os.stat(self.name, dir_fd=self.parent, follow_symlinks=False)) == fingerprint(self.before),
                'input-file-changed')

    def hash_bytes(self, maximum, collect=False):
        self.check()
        require(0 <= self.before.st_size <= maximum, 'input-byte-limit')
        hasher = hashlib.sha256()
        chunks = []
        count = 0
        while True:
            try:
                chunk = os.read(self.fd, min(65536, maximum + 1 - count))
            except InterruptedError:
                continue
            if not chunk:
                break
            count += len(chunk)
            require(count <= maximum, 'input-byte-limit')
            hasher.update(chunk)
            if collect:
                chunks.append(chunk)
        require(count == self.before.st_size, 'input-file-changed')
        self.check()
        return hasher.hexdigest(), b''.join(chunks) if collect else None


def verify(report_path, report_sha256, evidence_directory):
    require(is_digest(report_sha256), 'external-report-pin-required')
    try:
        with ExitStack() as stack:
            report = HeldPath(stack, report_path)
            digest, raw = report.hash_bytes(REPORT_MAXIMUM, collect=True)
            require(digest == report_sha256, 'external-report-pin-mismatch')
            references, causes = reference_digests(raw)
            root = HeldPath(stack, evidence_directory, directory=True)
            require(set(os.listdir(root.fd)) == references, 'evidence-directory-reference-set-mismatch')
            files = [(name, HeldPath.evidence_file(stack, root, name)) for name in sorted(references)]
            require(all(value.before.st_size <= FILE_MAXIMUM for _name, value in files)
                    and sum(value.before.st_size for _name, value in files) <= TOTAL_MAXIMUM,
                    'evidence-byte-limit')
            for name, value in files:
                actual, _ = value.hash_bytes(FILE_MAXIMUM)
                require(actual == name, 'observation-file-digest-mismatch')
            # Keep the same report/root/files open through the final namespace
            # and identity check. No metadata-only substitution for byte hashing.
            report.check()
            root.check()
            require(set(os.listdir(root.fd)) == references, 'evidence-directory-reference-set-mismatch')
            for _name, value in files:
                value.check()
            return {'schema': 'P05_ROUTE_OBSERVATION_FILE_CHECK_1',
                    'status': 'REFERENCED_FILE_BYTES_MATCH_ONLY', 'reportSHA256': report_sha256,
                    'observationReferences': len(SURFACES), 'resolvedFirstCauses': causes,
                    'uniqueFilesChecked': len(references), 'signatureChecked': False,
                    'semanticApprovalChecked': False, 'artifactAndDeviceBindingChecked': False,
                    'qualificationGranted': False}
    except OSError:
        raise VerificationError('input-file-access-rejected') from None


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--report', required=True)
    parser.add_argument('--report-sha256', required=True)
    parser.add_argument('--evidence-directory', required=True)
    args = parser.parse_args(argv)
    try:
        result = verify(args.report, args.report_sha256, args.evidence_directory)
        code = 0
    except VerificationError as error:
        result = {'schema': 'P05_ROUTE_OBSERVATION_FILE_CHECK_1', 'status': 'REJECTED',
                  'reason': error.reason, 'signatureChecked': False, 'qualificationGranted': False}
        code = 2
    print(json.dumps(result, sort_keys=True))
    return code


if __name__ == '__main__':
    raise SystemExit(main())
