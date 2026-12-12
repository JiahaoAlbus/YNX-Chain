#!/usr/bin/env python3
"""PUBLIC macOS host test only; neither iOS qualification nor upload authority."""
import hashlib
import json
import pathlib
import select
import shutil
import sqlite3
import subprocess
import sys
import tempfile

if sys.platform != 'darwin':
    print('SKIP: local draft host test requires macOS Foundation and SQLite; no device qualification')
    raise SystemExit(0)

here = pathlib.Path(__file__).resolve().parent
source = here.parent / 'ios/YNXCloud/CloudAtomicClaim.m'
harness = here / 'local-draft-host-check.m'
sha = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()
source_pin, harness_pin = sha(source), sha(harness)
root = pathlib.Path(tempfile.mkdtemp(prefix='ynx-public-draft-host-'))
root.chmod(0o700)
(root / 'React').mkdir()
(root / 'React/RCTBridgeModule.h').write_text('''#import <Foundation/Foundation.h>
typedef void (^RCTPromiseResolveBlock)(id result);
typedef void (^RCTPromiseRejectBlock)(NSString *code, NSString *message, NSError *error);
@protocol RCTBridgeModule @end
#define RCT_EXPORT_MODULE(name)
#define RCT_REMAP_METHOD(name, signature) - (void)signature
''')
shutil.copyfile(source, root / 'CloudAtomicClaim.m')
shutil.copyfile(harness, root / 'host-check.m')
if sha(root / 'CloudAtomicClaim.m') != source_pin or sha(root / 'host-check.m') != harness_pin:
    raise RuntimeError('Test source changed while copying')
binary = root / 'host-check'
subprocess.run(['xcrun', 'clang', '-fobjc-arc', '-fblocks', '-I' + str(root),
                str(root / 'host-check.m'), '-framework', 'Foundation', '-framework',
                'Security', '-lsqlite3', '-o', str(binary)], check=True, timeout=90)

def call(fixture, mode, identifier=''):
    args = [str(binary), str(fixture), mode]
    if mode != 'random':
        args.append(identifier)
    result = subprocess.run(args, capture_output=True, text=True, check=True, timeout=20)
    return result.stdout.strip() if mode == 'random' else json.loads(result.stdout)['result']

def interrupt(fixture, mode, identifier, marker):
    child = subprocess.Popen([str(binary), str(fixture), mode, identifier], stdin=subprocess.PIPE,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, bufsize=1)
    try:
        if not select.select([child.stdout], [], [], 20)[0] or child.stdout.readline().strip() != marker:
            raise RuntimeError('Did not reach exact transaction interruption point')
    finally:
        if child.poll() is None:
            child.terminate()  # Only the process created by this isolated test.
        child.communicate(timeout=20)
    if child.returncode >= 0:
        raise RuntimeError('Child did not stop at interruption point')

for mode, marker in [('interrupt', 'INSERTED_UNCOMMITTED'), ('commitlost', 'COMMITTED_UNACKNOWLEDGED')]:
    fixture = root / mode
    fixture.mkdir(mode=0o700)
    old_id, interrupted_id = call(fixture, 'random'), call(fixture, 'random')
    if old_id == interrupted_id or call(fixture, 'create', old_id) != 'STORED':
        raise RuntimeError('Original fixture setup failed')
    interrupt(fixture, mode, interrupted_id, marker)
    old, observed = call(fixture, 'read', old_id), call(fixture, 'read', interrupted_id)
    expected = hashlib.sha256(b'PUBLIC-ORIGINAL').hexdigest()
    if not isinstance(old, dict) or old.get('body') != 'PUBLIC-ORIGINAL' or old.get('digest') != expected:
        raise RuntimeError('Earlier local draft not preserved')
    if mode == 'interrupt' and observed is not None:
        raise RuntimeError('Uncommitted local draft unexpectedly observed')
    if mode == 'commitlost' and (not isinstance(observed, dict) or observed.get('body') != 'PUBLIC-ORIGINAL' or observed.get('digest') != expected):
        raise RuntimeError('Committed local draft not observed by original ID')

fixture = root / 'concurrent'
fixture.mkdir(mode=0o700)
if call(fixture, 'create', call(fixture, 'random')) != 'STORED':
    raise RuntimeError('Concurrent fixture initialization failed')
identifier = call(fixture, 'random')
children = [subprocess.Popen([str(binary), str(fixture), 'create', identifier] + extra, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, text=True) for extra in ([], ['alternate'])]
outcomes = []
for child in children:
    out, _ = child.communicate(timeout=20)
    if child.returncode != 0:
        raise RuntimeError('Concurrent child failed')
    outcomes.append(json.loads(out)['result'])
if sorted(outcomes) != ['EXISTS', 'STORED']:
    raise RuntimeError('Concurrent exclusive create differs')
winner = 'PUBLIC-ORIGINAL' if outcomes[0] == 'STORED' else 'PUBLIC-ALTERNATE'
observed = call(fixture, 'read', identifier)
if not isinstance(observed, dict) or observed.get('body') != winner or observed.get('digest') != hashlib.sha256(winner.encode()).hexdigest():
    raise RuntimeError('Concurrent loser changed the original local draft')
fixture = root / 'unqualified-claim'
fixture.mkdir(mode=0o700)
database = fixture / 'cloud-original-claim-v1.db'
with sqlite3.connect(database) as db:
    db.execute('CREATE TABLE original_claim (id TEXT PRIMARY KEY NOT NULL, digest TEXT NOT NULL)')
    db.execute('INSERT INTO original_claim(id,digest) VALUES(?,?)', ('c' * 32, 'd' * 64))
db.close()
before = sha(database)
if call(fixture, 'claim', 'a' * 32) != 'UNKNOWN' or sha(database) != before:
    raise RuntimeError('Unqualified native claim changed an existing original database')
if sha(source) != source_pin or sha(harness) != harness_pin or sha(root / 'CloudAtomicClaim.m') != source_pin:
    raise RuntimeError('Test source changed during run')
print('PASS: macOS host PUBLIC draft concurrency and before/after commit interruption; direct unqualified claim UNKNOWN, original database unchanged; no upload')
print('SOURCE SHA256:', source_pin, 'HARNESS SHA256:', harness_pin)
print('NOT iOS simulator/device; React bridge is a stub. Fixture:', root)
