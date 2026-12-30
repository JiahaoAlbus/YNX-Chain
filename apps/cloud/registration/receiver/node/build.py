"""Build only the macOS read-only peer observation addon, never an installer."""
from pathlib import Path
from hashlib import sha256
import json, platform, subprocess, sys

here = Path(__file__).resolve().parent
headers, out = map(Path, sys.argv[1:])
if platform.system() != 'Darwin' or platform.machine() != 'arm64':
    raise RuntimeError('Darwin arm64 required')
if out.resolve() != out or not (headers/'node_api.h').is_file():
    raise ValueError('Node include directory and fresh absolute output required')
src = (here.parent/'peer_identity_darwin.go').read_bytes()
pin = sha256(src).hexdigest()
if pin != 'e346c612c7c39d2d1cb20b2be40b1d8942179556ca98ca0f41d5557c4bf82924':
    raise RuntimeError('review original peer implementation before rebuilding')
out.mkdir(mode=0o700)
(out/'original-peer.h').write_bytes(src[src.index(b'#include'):src.index(b'*/')])
for name in ['peer.c','operator.mjs','wire.mjs']:
    (out/name).write_bytes((here/name).read_bytes())
addon = out/'e11-peer.node'
subprocess.run(['/usr/bin/clang','-std=c11','-Wall','-Wextra','-Werror',
    '-fvisibility=hidden','-arch','arm64','-mmacosx-version-min=27.2',
    '-DNAPI_VERSION=9','-I',headers,'-bundle','-undefined','dynamic_lookup',
    '-framework','CoreFoundation','-framework','Security','-lbsm',
    out/'peer.c','-o',addon],check=True)
subprocess.run(['/usr/bin/codesign','--verify','--strict',addon],check=True)
(out/'BUILD.json').write_text(json.dumps(dict(scope='development-only',peerSource=pin,
    files={p.name:sha256(p.read_bytes()).hexdigest() for p in sorted(out.iterdir())}),indent=2))
