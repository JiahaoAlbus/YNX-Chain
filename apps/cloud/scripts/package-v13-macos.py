"""Build and inspect a non-activating macOS component package for Cloud V13 R4."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import xml.etree.ElementTree as ET

LOCATION = Path('/Library/YNXCloud/Development/v13-r4')
IDENTIFIER = 'com.ynxweb4.cloud.development.v13.r4'
R4_PACKAGE = '34b625a2ec8b35b562025c8ec9944aa020a5fb0204ea52d0c9cd918c328f2087'
PAYLOAD = '4c2cebbdf69e7aa4dd08b14a470a6e55227eb015bf9e871deb082671e119b489'
PINS = {
    'daemon': '660a3d435b097dead19828f2141a61756ac8283d7a1c25860bc0d66c87b00988',
    'bridge': 'b2707c85c8ae71b5a06e2fbbe8c5652a850960985e8802538057597f443bac27',
    'verifier': '42c242eb29b7e1c5eafedd03dfce4a5df15df23de4aa1db89137ce120020bed0',
    'tls': 'e39501537c5f407136c9ed4f50e6df6bd6a96a7c2727e25bb8b584db2c0a1681',
    'stage': '470556db78fa5392bbdcb0e7c8b441bb5f3c5130c8c5b76cd2c029ee06b316b2',
}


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


def inputs(daemon, bundle, auth, tls_inventory):
    build = json.loads(read(daemon / 'BUILD.json', PINS['daemon']))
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
    require(len(rows) == 354, 'expected 5 daemon files, Node, 14 bridge and 334 Auth files')
    return rows


def mode(name):
    return 0o755 if name in ('bin/node', 'bin/ynx-cloudd') else 0o644


def verify(root, rows, installed=False):
    require(root.is_absolute() and root.resolve(strict=True) == root, root)
    if installed:
        require(root == LOCATION, 'unexpected installation directory')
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
        require(stat.S_IMODE(s.st_mode) == mode(name), name)
        if rows is not None:
            require(name in rows, name)
            read(path, rows[name][1])
            seen[name] = rows[name][1]
        else:
            seen[name] = digest(path.read_bytes())
    computed = digest(json.dumps(seen, sort_keys=True, separators=(',', ':')).encode())
    require(computed == PAYLOAD and len(seen) == 354, 'different payload')
    return {'checked': len(seen), 'payloadSHA256': computed, 'installedObservation': installed, 'approved': False,
            'registered': False, 'activated': False}


def command(*args):
    return subprocess.run(args, check=True, capture_output=True, text=True,
                          env={'PATH': '/usr/bin:/bin:/usr/sbin', 'LC_ALL': 'C'}).stdout


def build(out, rows):
    require(out.is_absolute() and out.resolve() == out, 'canonical absolute path required')
    out.mkdir(mode=0o700)
    root = out / 'payload'
    root.mkdir(mode=0o755)
    for name, (source, pin) in rows.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open('xb') as f:
            f.write(read(source, pin))
        path.chmod(mode(name))
    for directory in [root, *(p for p in root.rglob('*') if p.is_dir())]:
        directory.chmod(0o755)
    verify(root, rows)
    pkg = out / 'YNX-Cloud-V13-R4-Development.pkg'
    command('/usr/bin/pkgbuild', '--root', root, '--identifier', IDENTIFIER, '--version', '13.4',
            '--install-location', LOCATION, '--ownership', 'recommended', pkg)
    return inspect(pkg, out, rows)


def inspect(pkg, out, rows):
    expanded = out / 'expanded'
    command('/usr/sbin/pkgutil', '--expand-full', pkg, expanded)
    info = ET.parse(expanded / 'PackageInfo').getroot()
    require(info.get('identifier') == IDENTIFIER and info.get('install-location') == str(LOCATION)
            and info.find('scripts') is None and not (expanded / 'Scripts').exists(), 'unexpected installer')
    require(info.get('auth') == 'root' and info.get('relocatable') == 'false'
            and info.get('postinstall-action') == 'none' and info.get('version') == '13.4',
            'installer policy changed')
    require({p.name for p in expanded.iterdir()} == {'Payload', 'Bom', 'PackageInfo'}, 'extra metadata')
    payload = expanded / 'Payload'
    result = verify(payload, rows)
    expected = {'.': stat.S_IFDIR | 0o755}
    for path in payload.rglob('*'):
        expected['./' + str(path.relative_to(payload))] = path.lstat().st_mode
    listing = command('/usr/bin/lsbom', '-p', 'fmug', expanded / 'Bom')
    for line in listing.splitlines():
        file, perm, uid, gid = line.split('\t')
        require(uid == gid == '0' and expected.pop(file, None) == int(perm, 8), file)
    require(not expected, 'missing installer ownership records')
    for file in ('bin/node', 'bin/ynx-cloudd','bin/lib/libcrypto.3.dylib','bin/lib/libssl.3.dylib'):
        command('/usr/bin/codesign', '--verify', '--strict', payload / file)
    result['bomEntries'] = len(listing.splitlines())
    result.update(location=str(LOCATION), packageSHA256=digest(pkg.read_bytes()), pins=PINS,
                  packageSigned=False, minimumMacOS='27.2', platform='darwin-arm64')
    (out / 'INSTALL-CHECK.json').write_text(json.dumps(result, indent=2) + '\n')
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='action', required=True)
    assembler = commands.add_parser('build')
    for field in ('daemon', 'bundle', 'auth', 'tls_inventory', 'output'):
        assembler.add_argument(field, type=Path)
    commands.add_parser('check-installed')
    inspector = commands.add_parser('inspect-r4')
    inspector.add_argument('package', type=Path)
    inspector.add_argument('output', type=Path)
    args = parser.parse_args()
    if args.action == 'check-installed':
        if not os.path.lexists(LOCATION):
            print(json.dumps({'status': 'NOT_INSTALLED', 'activated': False}))
            raise SystemExit(1)
        print(json.dumps(verify(LOCATION, None, True)))
    elif args.action == 'inspect-r4':
        require(args.output.is_absolute() and args.output.resolve() == args.output, 'fresh physical output required')
        data = read(args.package, R4_PACKAGE)
        args.output.mkdir(mode=0o700)
        package = args.output / 'package.pkg'
        with package.open('xb') as target:
            target.write(data)
        result = inspect(package, args.output, None)
        require(result['packageSHA256'] == R4_PACKAGE, 'package changed during inspection')
        print(json.dumps(result))
    else:
        selected = inputs(args.daemon, args.bundle, args.auth, args.tls_inventory)
        print(json.dumps(build(args.output, selected)))
