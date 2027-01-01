"""Build and inspect a non-activating macOS component package for Cloud V13 R4."""
import argparse
from contextlib import ExitStack
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import xml.etree.ElementTree as ET

LOCATION = Path('/Library/YNXCloud/Development/v13-r4')
IDENTIFIER = 'com.ynxweb4.cloud.development.v13.r4'
REGISTRATION_PACKAGE = 'd585cb121e69a59447eefe3c00955ce26291e046f808cf98dd65de3f2e75dec4'
TLS_PACKAGE = '0d94d6ca36dec69fcf7285b3e46ae54e21eedd60481f4392f29d9cc4986bef3b'
R4_PACKAGE = '34b625a2ec8b35b562025c8ec9944aa020a5fb0204ea52d0c9cd918c328f2087'
PAYLOAD = '4c2cebbdf69e7aa4dd08b14a470a6e55227eb015bf9e871deb082671e119b489'
PINS = {
    'daemon': '660a3d435b097dead19828f2141a61756ac8283d7a1c25860bc0d66c87b00988',
    'bridge': 'b2707c85c8ae71b5a06e2fbbe8c5652a850960985e8802538057597f443bac27',
    'verifier': '42c242eb29b7e1c5eafedd03dfce4a5df15df23de4aa1db89137ce120020bed0',
    'tls': 'e39501537c5f407136c9ed4f50e6df6bd6a96a7c2727e25bb8b584db2c0a1681',
    'stage': '470556db78fa5392bbdcb0e7c8b441bb5f3c5130c8c5b76cd2c029ee06b316b2',
}


@dataclass(frozen=True)
class Profile:
    location: Path
    identifier: str
    version: str
    filename: str
    daemon: str
    payload: str
    count: int
    programs: tuple


R4 = Profile(LOCATION, IDENTIFIER, '13.4', 'YNX-Cloud-V13-R4-Development.pkg',
             PINS['daemon'], PAYLOAD, 354, ('bin/node', 'bin/ynx-cloudd'))
TLS = Profile(LOCATION.with_name('v13-r4-tls'), IDENTIFIER + '.tls', '13.4.1',
              'YNX-Cloud-V13-R4-TLS-Development.pkg',
              '98e7694db68b1cc3ba247b0a93b7f06b1b2a92568eeeb9f47ee71c95e7cabe0d',
              '7e44ed3024917a3cb3f6bf6463e0c187afdce8d7a17895002d1c9bdbc6b211ca',
              355, R4.programs + ('bin/ynx-ide-tls-review',))

REGISTRATION = Profile(LOCATION.with_name('v13-r4-registration'), IDENTIFIER + '.registration', '13.4.2',
                       'YNX-Cloud-V13-R4-Registration-Development.pkg',
                       '4323d583d142b08c3b3ed89f956ef6f2e45554babde0396896659cb9be52e214',
                       'e6edc1dd67d91cb8f59792f69a2889d0736526cc84f98c114c3149b4210bb197',
                       355, TLS.programs)


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read(path, pin):
    require(path.resolve(strict=True) == path and path.is_file(), path)
    data = path.read_bytes()
    require(digest(data) == pin, path)
    return data


def inputs(daemon, bundle, auth, tls_inventory, profile=R4):
    build = json.loads(read(daemon / 'BUILD.json', profile.daemon))
    sums = read(bundle / 'SHA256SUMS', PINS['bridge']).decode().splitlines()
    stage = json.loads(read(auth / 'STAGED.json', PINS['stage']))
    verifier = json.loads(read(bundle / 'sdk/verifier-inventory.json', PINS['verifier']))
    tls = json.loads(read(tls_inventory, PINS['tls']))
    require((stage['runner'], stage['tls'], stage['verifier']) == (1, 109, 224), 'stage mismatch')
    rows = {}

    def add(source, target, pin):
        require(target not in rows and not Path(target).is_absolute()
                and '..' not in Path(target).parts, target)
        rows[target] = (source, pin)

    for path, pin in build['files'].items():
        add(daemon / path, 'bin/' + path, pin)
    for line in sums:
        pin, path = line.split('  ', 1)
        if path == 'bin/node' or path.startswith('bridge/'):
            add(bundle / path, path, pin)
    for kind, files in [('tls', [tls['runner'], *tls['runtime']]), ('verifier', verifier['files'])]:
        for f in files:
            name = kind + '/' + f['path']
            add(auth / name, name, f['sha256'])
    require(len(rows) == profile.count, 'unexpected payload count')
    return rows


def mode(name, profile):
    return 0o755 if name in profile.programs else 0o644


def verify(root, rows, installed=False, profile=R4):
    require(root.is_absolute() and root.resolve(strict=True) == root, root)
    if installed:
        require(root == profile.location, 'unexpected installation directory')
        for parent in root.parents:
            s = parent.lstat()
            require(s.st_uid == 0 and not s.st_mode & 0o022 and stat.S_ISDIR(s.st_mode), parent)
    pending = [root]
    seen = {}
    while pending:
        path = pending.pop()
        s = path.lstat()
        require(not s.st_mode & 0o022 and (not installed or s.st_uid == 0), path)
        if stat.S_ISDIR(s.st_mode):
            require(stat.S_IMODE(s.st_mode) == 0o755, path)
            children = list(path.iterdir())
            require(children, 'unexpected empty directory')
            pending.extend(children)
            continue
        name = str(path.relative_to(root))
        require(stat.S_ISREG(s.st_mode) and s.st_nlink == 1 and s.st_size <= 128 << 20, name)
        require(stat.S_IMODE(s.st_mode) == mode(name, profile), name)
        if rows is not None:
            require(name in rows, name)
            read(path, rows[name][1])
            seen[name] = rows[name][1]
        else:
            seen[name] = digest(path.read_bytes())
    computed = digest(json.dumps(seen, sort_keys=True, separators=(',', ':')).encode())
    require(computed == profile.payload and len(seen) == profile.count, 'different payload')
    return {'checked': len(seen), 'payloadSHA256': computed, 'installedObservation': installed, 'approved': False,
            'registered': False, 'activated': False}


def public_runtime_files(root, inventory):
    # Hold the measured Node, runner and original dependencies together.
    # Never inspect profile, account, certificate or private-key paths.
    specs = json.loads(read(inventory, PINS['tls']))
    names = [('bin/node', '0f12fe7fbbaf1731081371967148b3de6e4bc585cabe23489599045e56954aea', 128 << 20)]
    for item in [specs['runner'], *specs['runtime']]:
        names.append(('tls/' + item['path'], item['sha256'], 16 << 20))
    require(len(names) == len({n for n, _, _ in names}) == 111, 'unexpected TLS inventory')
    require(root.resolve(strict=True) == root, 'physical directory required')
    def identity(s):
        return (s.st_dev, s.st_ino, s.st_uid, s.st_gid, s.st_mode, s.st_nlink,
                s.st_size, s.st_mtime_ns, s.st_ctime_ns)

    held = []
    with ExitStack() as stack:
        for name, pin, limit in names:
            path = root / name
            require(path.resolve(strict=True) == path and path.is_relative_to(root), name)
            fd = os.open(path, os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW | os.O_NONBLOCK)
            stack.callback(os.close, fd)
            before = os.fstat(fd)
            require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1
                    and 0 < before.st_size <= limit and not before.st_mode & 0o022, name)
            h = hashlib.sha256()
            remaining = before.st_size
            while remaining:
                block = os.read(fd, min(remaining, 1 << 20))
                require(block, name)
                remaining -= len(block)
                h.update(block)
            require(h.hexdigest() == pin, name)
            held.append((path, fd, before, pin))
        rows = []
        for path, fd, before, pin in held:
            for current in (os.fstat(fd), path.lstat()):
                require(identity(current) == identity(before)
                        and path.resolve(strict=True) == path, 'runtime changed during observation')
            rows.append(dict(path=str(path), sha256=pin, device=before.st_dev, inode=before.st_ino,
                             uid=before.st_uid, gid=before.st_gid, mode=before.st_mode,
                             nlink=before.st_nlink, bytes=before.st_size))
    return rows


def installed_review(profile, inventory):
    require(profile is REGISTRATION, 'registration profile required')
    result = verify(profile.location, None, True, profile)
    rows = public_runtime_files(profile.location, inventory)
    require(all(row['uid'] == 0 for row in rows), 'unexpected runtime owner')
    require(verify(profile.location, None, True, profile) == result, 'installation changed')
    require(public_runtime_files(profile.location, inventory) == rows, 'runtime identities changed')
    return dict(result, node=rows[0], runner=rows[1], runtime=rows[2:], authorityGranted=False)


def command(*args):
    return subprocess.run(args, check=True, capture_output=True, text=True,
                          env={'PATH': '/usr/bin:/bin:/usr/sbin', 'LC_ALL': 'C'}).stdout


def build(out, rows, profile=R4):
    require(out.is_absolute() and out.resolve() == out, 'canonical absolute path required')
    out.mkdir(mode=0o700)
    root = out / 'payload'
    root.mkdir(mode=0o755)
    for name, (source, pin) in rows.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open('xb') as f:
            f.write(read(source, pin))
        path.chmod(mode(name, profile))
    for directory in [root, *(p for p in root.rglob('*') if p.is_dir())]:
        directory.chmod(0o755)
    verify(root, rows, profile=profile)
    pkg = out / profile.filename
    command('/usr/bin/pkgbuild', '--root', root, '--identifier', profile.identifier, '--version', profile.version,
            '--install-location', profile.location, '--ownership', 'recommended', pkg)
    return inspect(pkg, out, rows, profile)


def inspect(pkg, out, rows, profile=R4):
    expanded = out / 'expanded'
    command('/usr/sbin/pkgutil', '--expand-full', pkg, expanded)
    info = ET.parse(expanded / 'PackageInfo').getroot()
    require(info.get('identifier') == profile.identifier and info.get('install-location') == str(profile.location)
            and info.find('scripts') is None and not (expanded / 'Scripts').exists(), 'unexpected installer')
    require(info.get('auth') == 'root' and info.get('relocatable') == 'false'
            and info.get('postinstall-action') == 'none' and info.get('version') == profile.version,
            'installer policy changed')
    require({p.name for p in expanded.iterdir()} == {'Payload', 'Bom', 'PackageInfo'}, 'extra metadata')
    payload = expanded / 'Payload'
    result = verify(payload, rows, profile=profile)
    expected = {'.': stat.S_IFDIR | 0o755}
    for path in payload.rglob('*'):
        expected['./' + str(path.relative_to(payload))] = path.lstat().st_mode
    listing = command('/usr/bin/lsbom', '-p', 'fmug', expanded / 'Bom')
    for line in listing.splitlines():
        file, perm, uid, gid = line.split('\t')
        require(uid == gid == '0' and expected.pop(file, None) == int(perm, 8), file)
    require(not expected, 'missing installer ownership records')
    for file in profile.programs + ('bin/lib/libcrypto.3.dylib','bin/lib/libssl.3.dylib'):
        command('/usr/bin/codesign', '--verify', '--strict', payload / file)
    result['bomEntries'] = len(listing.splitlines())
    result.update(location=str(profile.location), packageSHA256=digest(pkg.read_bytes()), pins=dict(PINS, daemon=profile.daemon),
                  packageSigned=False, minimumMacOS='27.2', platform='darwin-arm64')
    (out / 'INSTALL-CHECK.json').write_text(json.dumps(result, indent=2) + '\n')
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='action', required=True)
    assembler = commands.add_parser('build')
    for field in ('daemon', 'bundle', 'auth', 'tls_inventory', 'output'):
        assembler.add_argument(field, type=Path)
    checker = commands.add_parser('check-installed')
    checker.add_argument('--public-runtime-inventory', type=Path)
    inspector = commands.add_parser('inspect-r4')
    for command_parser in (assembler, checker, inspector):
        variant = command_parser.add_mutually_exclusive_group()
        variant.add_argument('--tls-review', action='store_true')
        variant.add_argument('--registration-review', action='store_true')
    inspector.add_argument('package', type=Path)
    inspector.add_argument('output', type=Path)
    args = parser.parse_args()
    profile = REGISTRATION if args.registration_review else TLS if args.tls_review else R4
    if args.action == 'check-installed':
        if not os.path.lexists(profile.location):
            print(json.dumps({'status': 'NOT_INSTALLED', 'activated': False}))
            raise SystemExit(1)
        if args.public_runtime_inventory:
            print(json.dumps(installed_review(profile, args.public_runtime_inventory)))
        else:
            print(json.dumps(verify(profile.location, None, True, profile)))
    elif args.action == 'inspect-r4':
        require(args.output.is_absolute() and args.output.resolve() == args.output, 'fresh physical output required')
        archive_pin = {REGISTRATION: REGISTRATION_PACKAGE, TLS: TLS_PACKAGE, R4: R4_PACKAGE}[profile]
        data = read(args.package, archive_pin)
        args.output.mkdir(mode=0o700)
        package = args.output / 'package.pkg'
        with package.open('xb') as target:
            target.write(data)
        result = inspect(package, args.output, None, profile)
        require(result['packageSHA256'] == archive_pin, 'package changed during inspection')
        print(json.dumps(result))
    else:
        selected = inputs(args.daemon, args.bundle, args.auth, args.tls_inventory, profile)
        print(json.dumps(build(args.output, selected, profile)))
