"""Bound owned QA files and preserve absolute capacity floors on shared disks."""
import os
from pathlib import Path
import stat

GIB = 1024 ** 3
DIRECTORY_BYTES = 64 * 1024 ** 2


def owned_tree_bytes(root):
    root = Path(root)
    first = root.lstat()
    if not stat.S_ISDIR(first.st_mode) or first.st_uid != os.getuid() or stat.S_IMODE(first.st_mode) != 0o700:
        raise RuntimeError('directory-owned-root-invalid')
    allocated = logical = 0
    pending = [root]
    entries = 0
    while pending:
        path = pending.pop()
        current = path.lstat()
        entries += 1
        if entries > 4096 or current.st_uid != first.st_uid or current.st_dev != first.st_dev:
            raise RuntimeError('directory-owned-inventory-invalid')
        if stat.S_ISDIR(current.st_mode):
            pending.extend(path.iterdir())
        elif stat.S_ISREG(current.st_mode) and current.st_nlink == 1:
            logical += current.st_size
        else:
            raise RuntimeError('directory-owned-file-type-invalid')
        allocated += current.st_blocks * 512
        if allocated > DIRECTORY_BYTES or logical > DIRECTORY_BYTES:
            raise RuntimeError('directory-owned-disk-limit')
    final = root.lstat()
    if (first.st_dev, first.st_ino) != (final.st_dev, final.st_ino):
        raise RuntimeError('directory-owned-root-changed')
    return dict(ownedAllocatedBytes=allocated, ownedLogicalBytes=logical, ownedEntries=entries)


def require_directory_resources(sample, root):
    if (sample['rssBytes'] > GIB or sample['memoryFreePercent'] < 20
            or sample['homeFreeBytes'] < 2 * GIB or sample['WDFreeBytes'] < 16 * GIB):
        raise RuntimeError('directory-absolute-resource-limit')
    return owned_tree_bytes(root)
