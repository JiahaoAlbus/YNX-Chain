"""Save the fixed public RFC only after the original HTTPS verifier accepts it."""
import hashlib
import json
import os
from pathlib import Path
import stat
import sys

import nym_https_stage_probe as stage

STAGE_SHA256 = 'a14cf0f3a1e1c5ffda4a0a18053890f93f1cec23535124b2109517bddca0aedc'


def publish_verified_bytes(directory, body, expected_size, expected_sha256):
    """Publish once in an owned private directory and independently read it back."""
    if len(body) != expected_size or hashlib.sha256(body).hexdigest() != expected_sha256:
        raise stage.PhaseFailure('DOWNLOAD_DOCUMENT_PIN_MISMATCH')
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
    parent = os.open(directory, flags)
    temp = '.rfc1928.partial'
    final = 'rfc1928.txt'
    made_temp = False
    descriptor = None
    try:
        metadata = os.fstat(parent)
        if metadata.st_uid != os.getuid() or stat.S_IMODE(metadata.st_mode) != 0o700:
            raise stage.PhaseFailure('DOWNLOAD_DIRECTORY_PERMISSIONS')
        descriptor = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC,
                             0o600, dir_fd=parent)
        made_temp = True
        with os.fdopen(descriptor, 'wb') as output:
            descriptor = None
            output.write(body)
            output.flush()
            os.fsync(output.fileno())
        os.link(temp, final, src_dir_fd=parent, dst_dir_fd=parent, follow_symlinks=False)
        os.unlink(temp, dir_fd=parent)
        made_temp = False
        os.fsync(parent)
        descriptor = os.open(final, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC, dir_fd=parent)
        with os.fdopen(descriptor, 'rb') as incoming:
            descriptor = None
            record = os.fstat(incoming.fileno())
            if (not stat.S_ISREG(record.st_mode) or record.st_uid != os.getuid()
                    or stat.S_IMODE(record.st_mode) != 0o600 or record.st_nlink != 1
                    or record.st_size != expected_size):
                raise stage.PhaseFailure('DOWNLOAD_READBACK_METADATA')
            readback = incoming.read(expected_size + 1)
        digest = hashlib.sha256(readback).hexdigest()
        if len(readback) != expected_size or digest != expected_sha256:
            raise stage.PhaseFailure('DOWNLOAD_READBACK_PIN_MISMATCH')
        return dict(filename=final, bytes=len(readback), SHA256=digest, mode='0600',
                    independentDiskReadback=True, installedBrowserDownload=False)
    finally:
        if descriptor is not None:
            os.close(descriptor)
        if made_temp:
            os.unlink(temp, dir_fd=parent)
        os.close(parent)


def main():
    if hashlib.sha256(Path(stage.__file__).read_bytes()).hexdigest() != STAGE_SHA256:
        raise SystemExit('fixed-HTTPS-stage-source-pin')
    # The original CLI owns the fixed target, SOCKS, CA, SNI and request deadline.
    # Its body reader checks complete framing and the fixed public document pin.
    original_read = stage.read_rfc_body
    saved = None
    output_args = sys.argv[1:]
    if output_args.count('--output') != 1:
        raise SystemExit('download-output-required')
    output = Path(output_args[output_args.index('--output') + 1])

    def read_and_save(response, progress):
        nonlocal saved
        body = original_read(response, progress)
        try:
            saved = publish_verified_bytes(output, body, stage.RFC_BYTES, stage.RFC_SHA256)
        except OSError:
            raise stage.PhaseFailure('DOWNLOAD_FILE_IO_FAILED') from None
        return body

    stage.read_rfc_body = read_and_save
    try:
        result = stage.main()
    finally:
        stage.read_rfc_body = original_read
    if result == 0 and saved is None:
        raise stage.PhaseFailure('DOWNLOAD_NOT_SAVED')
    if output.is_dir():
        with (output / 'download.json').open('x') as report:
            json.dump(dict(schema='YNX_NYM_FIXED_RFC_DOWNLOAD_V1', verifiedDownload=saved,
                           HTTPSStageExit=result, stageSourceSHA256=STAGE_SHA256,
                           productionQualification=False), report, indent=2)
            report.write('\n')
    return result


if __name__ == '__main__':
    raise SystemExit(main())
