"""Offline darwin/arm64 Core archive only. No custody code, keys or runtime loads."""
from hashlib import sha256
from pathlib import Path
import json
import os
import platform
import subprocess
import sys

HERE = Path(__file__).resolve().parent
SOURCE = 'fd9eafc495956a0620f21b03e10c883678d357c7d836db879f1d0e12cde3c546'
GO = '5742f0004c49c005313d88cd06df964b09cad6bcf2eac4506bdb90abc923b1f4'


def require(ok, label):
    if not ok:
        raise ValueError(label)


def digest(p):
    require(p.is_file() and not p.is_symlink(), 'REGULAR_FILE_REQUIRED')
    return sha256(p.read_bytes()).hexdigest()


def build(repo, tree, go, dest):
    require(os.getuid() == os.geteuid() != 0 and platform.system() == 'Darwin'
            and platform.machine() == 'arm64', 'WALLET_CORE_HOST')
    require(all(p.is_absolute() and p.resolve(strict=True) == p for p in (repo, tree, go, dest.parent))
            and dest.name not in ('', '.', '..') and tree not in dest.parents, 'WALLET_CORE_PATH')
    require(digest(go) == GO, 'WALLET_CORE_GO')
    env = dict(PATH='/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL='C', TMPDIR=str(dest), HOME=str(Path.home()),
               GOMAXPROCS='1', GOMEMLIMIT='160MiB', GOTOOLCHAIN='local', GOWORK='off', GOENV='off',
               GOPROXY='off', ZERO_AR_DATE='1', CGO_ENABLED='1', MACOSX_DEPLOYMENT_TARGET='13.0', GOOS='darwin', GOARCH='arm64')

    def verify():
        require(digest(tree / 'SOURCE.json') == SOURCE, 'WALLET_CORE_SOURCE')
        return subprocess.check_output([sys.executable, '-B', HERE / 'core.py', 'verify', repo, tree], cwd=HERE)

    initial = verify()
    dest.mkdir(mode=0o700)
    version = subprocess.check_output([go, 'version'], cwd=tree, env=env).decode('ascii').strip()
    require(version == 'go version go1.26.10 darwin/arm64', 'WALLET_CORE_VERSION')
    archive = dest / 'libynx_artifact_release.a'
    with (dest / 'build.log').open('xb') as log:
        subprocess.run([go, 'build', '-p', '1', '-trimpath', '-mod=readonly', '-buildmode=c-archive',
                        '-o', archive, './cmd/ynx-artifact-release-cabi'],
                       cwd=tree, env=env, stdout=log, stderr=subprocess.STDOUT, check=True)
    require(verify() == initial and digest(go) == GO, 'WALLET_CORE_INPUT_CHANGED')
    head = archive.with_suffix('.h')
    h = digest(archive)
    facts = json.loads(subprocess.check_output([sys.executable, '-B', HERE / 'image.py',
                                                'inspect', 'archive', archive, h], cwd=HERE))
    require(facts['structurallyCompatible'] and facts['sha256'] == h and digest(archive) == h,
            'WALLET_CORE_C_ABI')
    result = dict(version=version, goSHA256=GO, sourceSHA256=SOURCE, archiveSHA256=h,
                  headerSHA256=digest(head), inspection=facts, installed=False,
                  linkedToWallet=False, transactionApproved=False)
    with (dest / 'REVIEW.json').open('x', encoding='utf-8') as f:
        json.dump(result, f, sort_keys=True)
        f.write('\n')
    print(json.dumps(result, sort_keys=True))


if __name__ == '__main__':
    require(len(sys.argv) == 5, 'USAGE: archive.py REPOSITORY REVIEWED_CORE GO NEW_OUTPUT')
    os.umask(0o077)
    build(*(Path(v) for v in sys.argv[1:]))
