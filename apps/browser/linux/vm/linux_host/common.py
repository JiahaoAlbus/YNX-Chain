"""Small, owner-scoped file operations; never repair or replace unknown data."""
import contextlib
import errno
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import uuid

HASH = re.compile(r'[0-9a-f]{64}')
VERSION = re.compile(r'[0-9]+(?:\.[0-9]+){1,3}')
FILES = ('launcher.py', 'host_pulse.py', 'common.py', 'README.md')


def regular(path, private=False):
    path = Path(path)
    state = path.lstat()
    if not stat.S_ISREG(state.st_mode) or state.st_nlink != 1:
        raise ValueError('Expected a regular file, without hard links: ' + path.name)
    if private and (state.st_uid != os.getuid() or state.st_mode & 0o077):
        raise ValueError('Expected a current-user-only file: ' + path.name)
    return state


def digest(path):
    before = regular(path)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        opened = os.fstat(fd)
        if (before.st_dev, before.st_ino) != (opened.st_dev, opened.st_ino):
            raise ValueError('File changed while opening')
        result = hashlib.sha256()
        while data := os.read(fd, 1024 * 1024):
            result.update(data)
        after = os.fstat(fd)
        if (opened.st_size, opened.st_mtime_ns, opened.st_ctime_ns) != (
                after.st_size, after.st_mtime_ns, after.st_ctime_ns):
            raise ValueError('File changed while reading')
        return result.hexdigest()
    finally:
        os.close(fd)


def read_json(path):
    regular(path)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        with os.fdopen(fd, 'rb') as stream:
            data = stream.read(1024 * 1024 + 1)
        if len(data) > 1024 * 1024:
            raise ValueError('Metadata too large')
        return json.loads(data)
    except BaseException:
        # fdopen owns the fd, including exceptional exit.
        raise


def private_dir(path):
    path = Path(path).absolute()
    # Do not resolve a symlink and then accidentally accept its target.
    for parent in (path, *path.parents):
        if parent.is_symlink():
            raise ValueError('Symbolic directory paths are not accepted')
    if not path.exists():
        path.mkdir(mode=0o700, parents=True)
    state = path.lstat()
    if (not stat.S_ISDIR(state.st_mode) or state.st_uid != os.getuid()
            or state.st_mode & 0o077):
        raise ValueError('Directory must already be owned and private (0700): ' + str(path))
    return path


def fsync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def atomic_json(path, value):
    path = Path(path)
    temporary = path.with_name('.' + path.name + '-' + uuid.uuid4().hex)
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            json.dump(value, stream, ensure_ascii=False, indent=2, sort_keys=True)
            stream.write('\n')
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        fsync_dir(path.parent)
    finally:
        temporary.unlink(missing_ok=True)


def _clone_image(src, dest):
    """Only the immutable guest OS is eligible. No link to the source inode."""
    request = getattr(fcntl, 'FICLONE', None)
    if request is None or os.fstat(src).st_dev != os.fstat(dest).st_dev:
        return False
    try:
        fcntl.ioctl(dest, request, src)
    except OSError as error:
        # Only a clean, unsupported operation may use the existing streaming copy.
        # A permission, storage or I/O error must abort this installation.
        if error.errno not in (errno.EOPNOTSUPP, errno.ENOTTY, errno.ENOSYS, errno.EXDEV, errno.EINVAL):
            raise
        if os.fstat(dest).st_size or os.lseek(dest, 0, os.SEEK_CUR) or os.lseek(src, 0, os.SEEK_CUR):
            raise
        return False
    return True


def copy_verified(source, target, expected, mode=0o444, *, clone_image=False):
    if not HASH.fullmatch(expected):
        raise ValueError('A SHA-256 pin is required')
    source_state = regular(source)
    infd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC)
    try:
        opened = os.fstat(infd)
        if (source_state.st_dev, source_state.st_ino) != (opened.st_dev, opened.st_ino):
            raise ValueError('Input replaced while opening')
        outfd = os.open(target, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
        created = None
        try:
            with os.fdopen(outfd, 'r+b') as output:
                created = os.fstat(outfd)
                sha = hashlib.sha256()
                if clone_image and _clone_image(infd, outfd):
                    os.fsync(outfd)
                    if os.fstat(outfd).st_size != opened.st_size:
                        raise ValueError('Incomplete system image clone')
                    # Hash the actual new inode, even if the package was just verified.
                    output.seek(0)
                    while data := output.read(1024 * 1024):
                        sha.update(data)
                else:
                    while data := os.read(infd, 1024 * 1024):
                        sha.update(data)
                        output.write(data)
                after = os.fstat(infd)
                if (opened.st_size, opened.st_mtime_ns, opened.st_ctime_ns) != (
                        after.st_size, after.st_mtime_ns, after.st_ctime_ns):
                    raise ValueError('Input changed while copying')
                if sha.hexdigest() != expected:
                    raise ValueError('Input SHA-256 mismatch')
                output.flush()
                os.fchmod(output.fileno(), mode)
                os.fsync(output.fileno())
                if not os.path.samestat(created, regular(target)):
                    raise ValueError('Destination replaced during copy')
        except BaseException:
            with contextlib.suppress(FileNotFoundError):
                if created is not None and os.path.samestat(created, Path(target).lstat()):
                    Path(target).unlink()
            raise
    finally:
        os.close(infd)


@contextlib.contextmanager
def gate(root):
    root = private_dir(root)
    lock = root / 'Session.lock'
    fd = os.open(lock, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_CLOEXEC, 0o600)
    try:
        regular(lock, private=True)
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise RuntimeError('此资料盘正在使用；请先在原浏览器中正常关机。') from None
        yield fd
    finally:
        os.close(fd)


def validate_release(path):
    value = read_json(Path(path) / 'release.json')
    if (value.get('schema') != 'ynx-linux-host-v1' or value.get('profileSchema') != 1
            or value.get('guestArchitecture') != 'aarch64'
            or not VERSION.fullmatch(str(value.get('version', '')))
            or not HASH.fullmatch(str(value.get('imageSHA256', '')))
            or not HASH.fullmatch(str(value.get('templateSHA256', '')))
            or set(value.get('files', {})) != set(FILES)):
        raise ValueError('Unsupported or incomplete release metadata')
    for name in FILES:
        pin = value['files'][name]
        if not HASH.fullmatch(str(pin)) or digest(Path(path) / name) != pin:
            raise ValueError('Launcher file identity mismatch: ' + name)
    return value


def check_qcow(path, qemu_img, standalone=True):
    regular(path)
    env = {'PATH': '/usr/bin:/bin', 'LANG': 'C.UTF-8'}
    completed = subprocess.run([str(qemu_img), 'info', '--output=json', '-f', 'qcow2', str(path)],
                               check=True, capture_output=True, timeout=30, env=env)
    info = json.loads(completed.stdout)
    special = info.get('format-specific', {}).get('data', {})
    if (info.get('format') != 'qcow2' or info.get('encrypted')
            or (standalone and any('backing' in key for key in info))
            or special.get('data-file') or special.get('encrypt')):
        raise ValueError('Unsupported external, encrypted or backed qcow2 input')
    subprocess.run([str(qemu_img), 'check', '-q', '-f', 'qcow2', str(path)],
                   check=True, timeout=120, stdin=subprocess.DEVNULL, env=env)
    return info
