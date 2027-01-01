"""Assemble the V13 development daemon and TLS review command without activation."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

BASE = '877b7aaa8112cf480730a5641cfe9fcfbcaaa0513b52856fa6601195bdd8677b'
DELTA = '4f4a3e2c0b32c5d6aa04f01be2fa1e73572b5fab6f3da3006cd6fee7da17cf86'
REVIEW = '20b9b563b4c69b0be51e1db208cbda98622ce24b59ad88a31f0a631d5f101fea'
REGISTRY = 'internal/authservertls/cloud_v13_registry.go'
TAGS = 'cloud_auth_v2,cloud_http_v5,cloud_auth_finite_get,cloud_link_finite_get,securelink_openssl,securelink_reviewed_server_tls'


def digest(value):
    return hashlib.sha256(value).hexdigest()


def exact(path, expected):
    if path.resolve(strict=True) != path or not path.is_file():
        raise ValueError(path)
    data = path.read_bytes()
    if digest(data) != expected:
        raise ValueError(path)
    return data


REGISTRATION_DELTA = {'main.go': '632fc48332c87f9a0942c53b14d9ef724918493a629aca7f9e36e7f966bfdb0b',
    'ide_registrations.go': '1c69566d7351fc9dc92d382206bde0082ff4ae99347f474d18e2864a55bcb900',
    'ide_registrations_unavailable.go': '2f51a0f18800bf858849d441ce9fd126ee649ada1f07a0adb5d217765241c75f',
    'ide_runtime_source.go': '38c8c566284fe8d7b1528fb1e1cf49863fd9ee01bbecdc11b8a9722590afc80b',
    'ide_registration_review_test.go': '912d5a8c0dae3f65a6459200384f82deb9e142709bb67808e85548d24903c18e'}


def assemble(base, link, output, registration=False):
    manifest = json.loads(exact(base/'V13-LINK-SOURCE.json', BASE))
    delivery = json.loads(exact(link/'SOURCE.json', DELTA))
    exact(link/'TLS-REVIEW-INPUTS.json', REVIEW)
    files = manifest['files']
    updates = delivery['runtime']
    if (delivery['baseSourceSHA256'] != BASE or len(files) != 556 or len(updates) != 4
            or set(files).intersection(updates) != {REGISTRY}
            or delivery['before'][REGISTRY] != files[REGISTRY] or delivery['compiledRowChanges'] != 0):
        raise ValueError('unexpected TLS integration graph')
    if output.resolve() != output or output.is_relative_to(base) or output.is_relative_to(link):
        raise ValueError('use a fresh absolute output outside the inputs')
    output.mkdir(mode=0o700)
    source = output/'source'
    cmd = 'apps/cloud/cmd/ynx-cloudd/'
    changes = {cmd+name: pin for name, pin in REGISTRATION_DELTA.items()} if registration else {}
    if registration and set(changes).difference(files) != {cmd+'ide_registration_review_test.go'}:
        raise ValueError('unexpected registration graph')
    for name, pin in files.items():
        data = exact(base/name, pin)
        if name != REGISTRY and name not in changes:
            target = source/name
            target.parent.mkdir(parents=True,exist_ok=True)
            target.write_bytes(data)
    for name, pin in updates.items():
        data = exact(link/'runtime'/name, pin)
        target = source/name
        target.parent.mkdir(parents=True,exist_ok=True)
        with target.open('xb') as stream:
            stream.write(data)
    for name, pin in changes.items():
        local = Path(__file__).resolve().parents[1]/'cmd/ynx-cloudd'/Path(name).name
        with (source/name).open('xb') as stream:
            stream.write(exact(local, pin))
    expected = files | updates | changes
    def validate():
        if {str(p.relative_to(source)) for p in source.rglob('*') if not p.is_dir()} != set(expected):
            raise ValueError('source set changed')
        for name, pin in expected.items():
            exact(source/name, pin)
    validate()
    env = {k:os.environ[k] for k in ('PATH','HOME','GOCACHE','TMPDIR','PKG_CONFIG_PATH')}
    env.update(GOPROXY='off',GOWORK='off',GOENV='off',GOTOOLCHAIN='go1.26.10',CGO_ENABLED='1',GOTMPDIR=env['TMPDIR'])
    def go(*args):
        return subprocess.check_output(['go',*args],cwd=source,env=env,text=True)
    if go('env','GOVERSION','GOOS','GOARCH').split()!=['go1.26.10','darwin','arm64']:
        raise RuntimeError('expected Go 1.26.10 on Darwin arm64')
    (output/'bin').mkdir()
    go('build','-mod=readonly','-buildvcs=false','-trimpath','-p','2','-tags',TAGS,
       '-o',str(output/'bin')+'/', './apps/cloud/cmd/ynx-cloudd','./cmd/ynx-ide-tls-review')
    products = {}
    for name in ('ynx-cloudd','ynx-ide-tls-review'):
        path = output/'bin'/name
        meta = go('version','-m',str(path))
        if '-tags='+TAGS not in meta or 'ide_ledger_custodian' in meta or 'securelink_public_server_tls_test' in meta:
            raise RuntimeError('unexpected build settings')
        (output/(name+'.metadata')).write_text(meta)
        products[name]=digest(path.read_bytes())
    validate()
    report = dict(base=BASE, link=DELTA, review=REVIEW, files=expected, tags=TAGS,
                  products=products, installed=False, activated=False, registered=False, approved=False)
    if registration:
        report['registrationReviewInputs'] = changes
    (output/'BUILD.json').write_text(json.dumps(report,indent=2)+'\n')
    print(len(expected), products)


if __name__ == '__main__':
    registration = sys.argv[1:2] == ['--registration-review']
    args = sys.argv[2:] if registration else sys.argv[1:]
    assemble(*map(Path, args), registration=registration)
