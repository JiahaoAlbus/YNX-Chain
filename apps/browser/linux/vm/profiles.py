"""First boot and updates. Only mount an ext4 image made for this appliance."""
from pathlib import Path
import os
import pwd
import stat
import subprocess


def initialize():
    root = Path("/srv/ynxprofiles")
    if os.geteuid() != 0 or not os.path.ismount(root) or root.is_symlink():
        raise RuntimeError("profile volume missing")
    if not Path("/etc/ynx-dedicated-guest").read_text().strip() == "ynx-debian13-browser-v1":
        raise RuntimeError("dedicated console required")
    dev = Path("/dev/disk/by-id/virtio-YNXPROFILES1")
    if (not dev.is_block_device() or dev.stat().st_rdev != root.stat().st_dev
            or subprocess.check_output(["/usr/sbin/blkid", "-s", "LABEL", "-o", "value",
                                        str(dev)]).strip() != b"YNXPROFILES"):
        raise RuntimeError("unexpected profile volume")
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
    parent = os.open(root, flags)
    try:
        meta = os.fstat(parent)
        if meta.st_uid or meta.st_gid or meta.st_mode & 0o022:
            raise RuntimeError("unexpected profile root")
        os.fchmod(parent, 0o700)
        modes = ["standard", "tor", "nym"]
        if Path("/usr/lib/ynx-browser/experimental-chain").is_file():
            modes.append("chain")
        for mode in modes:
            account = pwd.getpwnam("ynx-" + mode)
            if account.pw_uid == 0 or account.pw_gid == 0:
                raise RuntimeError("unexpected profile owner")
            created = False
            try:
                os.mkdir(mode, 0o700, dir_fd=parent)
                created = True
            except FileExistsError:
                pass
            fd = os.open(mode, flags, dir_fd=parent)
            try:
                if created:
                    os.fchown(fd, account.pw_uid, account.pw_gid)
                    os.fchmod(fd, 0o700)
                    os.fsync(fd)
                state = os.fstat(fd)
                if (stat.S_IMODE(state.st_mode) != 0o700 or state.st_dev != meta.st_dev
                        or (state.st_uid, state.st_gid) != (account.pw_uid, account.pw_gid)):
                    raise RuntimeError("profile owner changed; preserve original data")
            finally:
                os.close(fd)
        os.fsync(parent)
    finally:
        os.close(parent)


if __name__ == "__main__":
    initialize()

