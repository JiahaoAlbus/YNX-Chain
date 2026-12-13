"""Compare a local account QA install to its exact archive without opening accounts."""
from hashlib import sha256
from pathlib import Path, PurePosixPath
import json, os, stat, sys, zipfile


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def inspect(archive, folder):
    base = Path(folder)
    require(base.is_absolute() and base.resolve(strict=True) == base and base.is_dir(), "app location")
    source = Path(archive)
    require(source.resolve(strict=True) == source and source.is_file(), "archive location")
    before = source.stat()
    root = 'YNX Wallet Account QA.app'
    entries = {}
    with zipfile.ZipFile(source) as z:
        for entry in z.infolist():
            name = entry.filename.rstrip('/')
            parts = PurePosixPath(name).parts
            require(parts and parts[0] == root and '..' not in parts and name == '/'.join(parts) and
                    name not in entries and not any(p.startswith('._') for p in parts), 'archive entry')
            entries[name] = entry
        seen = set()
        directories = [base]
        counts = {'links': 0, 'files': 0, 'dirs': 0}
        manifest = sha256()
        while directories:
            item = directories.pop()
            name = PurePosixPath(root, item.relative_to(base)).as_posix()
            require(name in entries and name not in seen, 'unexpected file')
            row = entries[name]
            st = item.lstat()
            kind = row.external_attr >> 16
            require(st.st_mode == kind, 'permissions or file type changed')
            seen.add(name)
            if stat.S_ISDIR(kind):
                require(row.is_dir(), 'directory type')
                directories.extend(sorted(item.iterdir(), reverse=True))
                counts['dirs'] += 1
                data = b''
            elif stat.S_ISLNK(kind):
                require(item.resolve(strict=True).is_relative_to(base), 'link outside app')
                data = os.fsencode(os.readlink(item))
                counts['links'] += 1
            else:
                require(stat.S_ISREG(kind) and st.st_nlink == 1 and st.st_size == row.file_size,
                        'unrecognized leaf')
                data = item.read_bytes()
                counts['files'] += 1
            require(z.read(row) == data, 'different bytes')
            manifest.update(json.dumps([name, kind, sha256(data).hexdigest()], ensure_ascii=True).encode()+b'\n')
        require(seen == set(entries), 'incomplete app')
    digest = sha256()
    with source.open('rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            digest.update(block)
    after = source.stat()
    require(all(getattr(before, k) == getattr(after, k) for k in
                ('st_dev','st_ino','st_mtime_ns','st_ctime_ns','st_size')), 'archive changed')
    return dict(counts, entries=len(entries), archiveSHA256=digest.hexdigest(), inventorySHA256=manifest.hexdigest())


if __name__ == '__main__':
    require(len(sys.argv)==3, 'archive path and application path required')
    print(json.dumps(inspect(*sys.argv[1:]), sort_keys=True))
