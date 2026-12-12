"""Offline comparison of an original fixed Tor pair with a signed successor.

This produces review evidence, never runtime admission. It does not sign, assess
Gatekeeper policy, stage a supply, edit compiled pins, or execute either input.
Only the already reviewed thin arm64 executables are supported. A different
layout requires explicit review rather than weaker payload comparison.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import struct
import subprocess
import tempfile

ORIGINALS = {
    'arti': ('2.7.0', 'fbb7d956875f58b5bf25f329c3066d437d9a223098d450a1c7209970634d8e6a'),
    'lyrebird': ('0.9.0', '7c0ac55caec0d0977477cbe3fcba4ea35867d84876af7d61c7f7373b1f2f3e1d'),
}
MAX_BYTES = 64 * 1024 * 1024


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_executable(path, *, maximum=MAX_BYTES, require_executable=True):
    path = Path(path).absolute()
    if path.resolve(strict=True) != path:
        raise ValueError('executable path uses a symlink')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        if (not stat.S_ISREG(before.st_mode) or before.st_nlink != 1
                or before.st_mode & 0o022 or (require_executable and not before.st_mode & 0o111)
                or not 0 < before.st_size <= maximum):
            raise ValueError('unsafe or unbounded executable input')
        data = bytearray()
        while len(data) <= before.st_size:
            chunk = os.read(fd, min(65536, before.st_size + 1 - len(data)))
            if not chunk:
                break
            data.extend(chunk)
        fields = lambda s: (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns,
                            s.st_mode, s.st_uid, s.st_nlink)
        if (len(data) != before.st_size or fields(os.fstat(fd)) != fields(before)
                or fields(path.lstat()) != fields(before)):
            raise ValueError('executable input changed during intake')
        return bytes(data)
    finally:
        os.close(fd)


def payload_projection(data):
    """Retain every pre-signature byte except three explicit signature size fields.

    LC_CODE_SIGNATURE's offset is retained: shifting/adding commands or moving
    the signature is not accepted by this conservative original-pair contract.
    Both LINKEDIT extents must still end exactly at EOF. This is a byte comparison,
    not a substitute for cryptographic signature validation or source provenance.
    """
    if not 32 <= len(data) <= MAX_BYTES:
        raise ValueError('Mach-O size outside fixed contract')
    magic, cpu, _, kind, count, command_bytes, _, _ = struct.unpack_from('<8I', data)
    if (magic != 0xfeedfacf or cpu != 0x100000c or kind != 2
            or not 1 <= count <= 256 or not 0 < command_bytes <= 65536
            or 32 + command_bytes > len(data)):
        raise ValueError('only the fixed thin arm64 executable layout is supported')
    position = 32
    signature = linkedit = None
    for _ in range(count):
        if position + 8 > 32 + command_bytes:
            raise ValueError('truncated load command')
        command, size = struct.unpack_from('<II', data, position)
        if size < 8 or size % 8 or position + size > 32 + command_bytes:
            raise ValueError('invalid load command extent')
        if command == 0x1d:
            if signature is not None or size != 16:
                raise ValueError('ambiguous signature load command')
            offset, length = struct.unpack_from('<II', data, position + 8)
            signature = (position, offset, length)
        if command == 0x19:
            if size < 72:
                raise ValueError('short segment command')
            sections = struct.unpack_from('<I', data, position + 64)[0]
            if size != 72 + 80 * sections:
                raise ValueError('invalid segment section extent')
            if data[position + 8:position + 24] == b'__LINKEDIT\0\0\0\0\0\0':
                if linkedit is not None or sections != 0:
                    raise ValueError('ambiguous LINKEDIT segment')
                vm_size, file_offset, file_size = struct.unpack_from('<QQQ', data, position + 32)
                linkedit = (position, vm_size, file_offset, file_size)
        position += size
    if position != 32 + command_bytes or signature is None or linkedit is None:
        raise ValueError('missing fixed signature/segment layout')
    command_position, offset, length = signature
    segment_position, vm_size, file_offset, file_size = linkedit
    if (offset < position or length < 8 or offset + length != len(data)
            or file_offset > offset or file_offset + file_size != len(data)
            or vm_size not in {file_size, (file_size + 4095) // 4096 * 4096,
                               (file_size + 16383) // 16384 * 16384}):
        raise ValueError('signature or LINKEDIT does not end at EOF')
    prefix = bytearray(data[:offset])
    prefix[command_position + 12:command_position + 16] = bytes(4)
    prefix[segment_position + 32:segment_position + 40] = bytes(8)
    prefix[segment_position + 48:segment_position + 56] = bytes(8)
    return bytes(prefix)


def checked_signature(path, team, identifier, evidence):
    """Standard codesign verification of a private immutable byte snapshot only."""
    requirement = ('anchor apple generic and certificate leaf[subject.OU] = "' + team
                   + '" and identifier "' + identifier + '"')
    commands = [
        ['/usr/bin/codesign', '--verify', '--strict', '--all-architectures', '-R=' + requirement, str(path)],
        ['/usr/bin/codesign', '--display', '--verbose=4', str(path)],
    ]
    captured = []
    for index, argv in enumerate(commands):
        stdout = evidence / f'codesign-{index}.stdout'
        stderr = evidence / f'codesign-{index}.stderr'
        with stdout.open('xb') as out, stderr.open('xb') as err:
            child = subprocess.Popen(argv, stdout=out, stderr=err)
            timed_out = False
            try:
                child.wait(timeout=10)
            except subprocess.TimeoutExpired:
                timed_out = True
                child.kill(); child.wait(timeout=2)
        record = dict(argv=argv, pid=child.pid, originalWait=child.returncode,
                      reaped=child.poll() is not None, timedOut=timed_out)
        (evidence / f'codesign-{index}.json').write_text(json.dumps(record, indent=2) + '\n')
        if child.returncode != 0 or timed_out:
            raise ValueError('standard signature requirement rejected; see original codesign receipt')
        if stdout.stat().st_size + stderr.stat().st_size > 65536:
            raise ValueError('signature metadata output exceeded bound')
        captured.append(stderr.read_text())
    return signature_metadata(captured[1], team, identifier, requirement)


def signature_metadata(text, team, identifier, requirement):
    # Metadata is supplementary: only called after standard cryptographic verification.
    fields = dict(line.split('=', 1) for line in text.splitlines() if '=' in line)
    if (fields.get('TeamIdentifier') != team or fields.get('Identifier') != identifier
            or fields.get('Signature') == 'adhoc'
            or re.fullmatch('[a-f0-9]{40}|[a-f0-9]{64}', fields.get('CDHash', '')) is None):
        raise ValueError('signature identity metadata differs from explicit expectation')
    return dict(teamIdentifier=team, identifier=identifier, codeDirectoryHash=fields['CDHash'],
                standardRequirement=requirement, notPlatformAdmission=True)


def inspect_pair(original, signed, expectations, output):
    if (not isinstance(expectations, dict)
            or set(expectations) != {'reviewedTeamIdentifier', 'executables'}
            or not isinstance(expectations['reviewedTeamIdentifier'], str)
            or re.fullmatch('[A-Z0-9]{10}', expectations['reviewedTeamIdentifier']) is None
            or not isinstance(expectations['executables'], dict)
            or set(expectations['executables']) != set(ORIGINALS)):
        raise ValueError('exact public signing expectations required; not an authority')
    result = {}
    for name, (version, original_hash) in ORIGINALS.items():
        expectation = expectations['executables'][name]
        if (not isinstance(expectation, dict) or set(expectation) != {'identifier', 'signedSHA256'}
                or not isinstance(expectation['identifier'], str) or not isinstance(expectation['signedSHA256'], str)
                or re.fullmatch('[a-zA-Z0-9_.-]{1,200}', expectation['identifier']) is None
                or re.fullmatch('[a-f0-9]{64}', expectation['signedSHA256']) is None):
            raise ValueError('exact signed hash and identifier required')
        before = read_executable(Path(original) / name)
        after = read_executable(Path(signed) / name)
        if digest(before) != original_hash or digest(after) != expectation['signedSHA256']:
            raise ValueError('pre-sign or post-sign full-byte pin mismatch')
        projection = payload_projection(before)
        if payload_projection(after) != projection:
            raise ValueError('executable changed beyond the supported signature fields')
        evidence = output / name; evidence.mkdir(mode=0o700)
        # Signature verification uses these exact bytes, not a path that could be
        # replaced between the original hash read and a separate codesign process.
        with tempfile.TemporaryDirectory(prefix='verified-bytes-', dir=evidence) as temporary:
            copy = Path(temporary) / name
            with copy.open('xb') as stream:
                stream.write(after)
            copy.chmod(0o500)
            identity = checked_signature(copy, expectations['reviewedTeamIdentifier'], expectation['identifier'], evidence)
        result[name] = dict(version=version, originalSHA256=original_hash, signedSHA256=digest(after),
                            preSignatureProjectionSHA256=digest(projection), codeSignature=identity)
    return dict(schema='YNX_TOR_SIGNED_SUCCESSOR_REVIEW_V1', executables=result,
                comparison='All pre-signature bytes equal except LC_CODE_SIGNATURE.datasize and LINKEDIT.vmsize/filesize',
                runtimePinsUpdated=False, supplyStaged=False, platformAdmission='NOT_ASSESSED',
                qualification='NOT_GRANTED', callerExpectationsAreAuthority=False,
                originalAReviewRequired='Bind these exact signed hashes/identities and original source provenance in a new compiled supply contract; keep V1 unchanged')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--original', type=Path, required=True)
    parser.add_argument('--signed', type=Path, required=True)
    parser.add_argument('--expectations', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    args.output.mkdir(mode=0o700, parents=True, exist_ok=False)
    try:
        raw = read_executable(args.expectations, maximum=16384, require_executable=False)
        def unique(items):
            result = {}
            for key, value in items:
                if key in result:
                    raise ValueError('duplicate expectation key')
                result[key] = value
            return result
        record = inspect_pair(args.original, args.signed, json.loads(raw, object_pairs_hook=unique), args.output)
        record['expectationsSHA256'] = digest(raw)
        record['status'] = 'SIGNATURE_AND_BYTE_COMPARISON_VERIFIED_NOT_ADMITTED'
        code = 0
    except (ValueError, TypeError, KeyError, OSError, struct.error) as error:
        record = dict(status='REJECTED', firstCause=str(error), runtimePinsUpdated=False, supplyStaged=False,
                      platformAdmission='NOT_ASSESSED', qualification='NOT_GRANTED')
        code = 2
    (args.output / 'RESULT.json').write_text(json.dumps(record, indent=2) + '\n')
    return code


if __name__ == '__main__':
    raise SystemExit(main())
