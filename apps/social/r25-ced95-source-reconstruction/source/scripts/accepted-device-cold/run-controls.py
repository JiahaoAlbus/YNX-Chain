#!/usr/bin/env python3
"""PUBLIC host control; independent JVMs, not device or power-loss evidence."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile

REL = 'modules/native-matrix/android/src/main/java/com/ynx/social/matrix/VeilAcceptedDeviceOriginalStore.kt'

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def require(condition, message):
    if not condition:
        raise RuntimeError(message)

def inventory(base):
    result = {}
    for path in sorted(base.rglob('*')):
        if path.is_file():
            info = path.stat()
            result[str(path.relative_to(base))] = {'sha256': digest(path), 'size': info.st_size, 'inode': info.st_ino, 'device': info.st_dev}
    return result

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ['source-root', 'manifest', 'android-jar', 'kotlinc', 'java', 'output-root']:
        parser.add_argument('--' + name, required=True, type=Path)
    args = parser.parse_args()
    root = args.source_root.resolve(strict=True)
    manifest = args.manifest.resolve(strict=True)
    android = args.android_jar.resolve(strict=True)
    kotlin = args.kotlinc.resolve(strict=True)
    java = args.java.resolve(strict=True)
    output = args.output_root.resolve(strict=True)
    fixture = Path(__file__).resolve().with_name('ColdOriginalProcessControl.kt')
    require(root.is_dir() and output.is_dir(), 'source and output roots must be directories')
    for p in (manifest, android, kotlin, java, fixture): require(p.is_file(), f'missing input: {p}')
    require(os.access(java, os.X_OK), 'java is not executable')
    data = json.loads(manifest.read_text())
    require(Path(data['root']).resolve(strict=True) == root, 'manifest root mismatch')
    rows = [row for row in data['files'] if row['path'] == REL]
    require(len(rows) == 1, 'manifest must contain one production Store')
    source = root / REL
    require(source.is_file() and not source.is_symlink(), 'production Store missing or symlink')
    source_hash = digest(source)
    require(source_hash == rows[0]['sha256'] and source.stat().st_size == rows[0]['bytes'], 'production Store preimage mismatch')
    manifest_hash = digest(manifest)
    out = Path(tempfile.mkdtemp(prefix='accepted-device-cold-', dir=output))
    jar = out / 'control.jar'
    compiler = ['bash', str(kotlin), str(source), str(fixture), '-classpath', str(android), '-jvm-target', '17', '-include-runtime', '-d', str(jar)]
    with (out / 'compile.log').open('w') as log:
        compiled = subprocess.run(compiler, stdout=log, stderr=subprocess.STDOUT, timeout=120)
    require(compiled.returncode == 0, f'compile failed; see {out / "compile.log"}')
    require(digest(source) == source_hash and digest(manifest) == manifest_hash, 'source or manifest changed while compiling')
    results = []
    for point, expected in [('before_link', 71), ('after_link', 72), ('after_directory_sync', 73)]:
        base = out / ('case-' + point)
        base.mkdir()
        def invoke(mode):
            command = [str(java), '-cp', str(jar) + os.pathsep + str(android), 'com.ynx.social.matrix.ColdOriginalProcessControl', mode, point, str(base)]
            proc = subprocess.run(command, capture_output=True, text=True, timeout=20)
            (out / (point + '-' + mode + '.log')).write_text(proc.stdout + proc.stderr)
            return proc
        writer = invoke('write')
        before = inventory(base)
        reader = invoke('read')
        after = inventory(base)
        require(writer.returncode == expected and reader.returncode == 0, f'{point}: unexpected exit')
        require(before == after, f'{point}: read changed original files')
        require(('READ_RETAINED_UNKNOWN' if point == 'before_link' else 'READ_ORIGINAL_MATCH') in reader.stdout, f'{point}: wrong read')
        staged = before.get('social-accepted-device-original-v1/device.original.new')
        final = before.get('social-accepted-device-original-v1/device.original')
        require(staged is not None and staged['size'] > 0, f'{point}: missing staged original')
        if point == 'before_link': require(final is None, 'unexpected published original')
        else: require(final is not None and (staged['device'], staged['inode'], staged['sha256']) == (final['device'], final['inode'], final['sha256']), f'{point}: originals not same hardlink')
        results.append({'point': point, 'writerExit': writer.returncode, 'readerExit': reader.returncode, 'writer': writer.stdout.strip(), 'reader': reader.stdout.strip(), 'before': before, 'after': after})
        print(point, writer.returncode, reader.stdout.strip(), flush=True)
    require(digest(source) == source_hash and digest(manifest) == manifest_hash, 'source or manifest changed during control')
    report = {'productionSource': str(source), 'productionSha256': source_hash, 'manifestSha256': manifest_hash, 'fixtureSha256': digest(fixture), 'androidJarSha256': digest(android), 'kotlincSha256': digest(kotlin), 'java': str(java), 'cases': results, 'note': 'PUBLIC host JVM process halt; not Android, power loss, authorization, or exception first-cause evidence'}
    (out / 'RESULT.json').write_text(json.dumps(report, indent=2) + '\n')
    print('result', out / 'RESULT.json', flush=True)

if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, RuntimeError, subprocess.SubprocessError) as error:
        print('CONTROL FAILED:', error, flush=True)
        raise SystemExit(1)
