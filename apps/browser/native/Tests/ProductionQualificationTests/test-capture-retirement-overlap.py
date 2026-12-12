#!/usr/bin/env python3
"""Exercise overlapping observation reads and retirement; no signing or route startup."""
import argparse
import os
import platform
import subprocess
import tempfile
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', required=True, type=Path)
args = parser.parse_args()
out = args.output.resolve()
out.mkdir(mode=0o700)
here = Path(__file__).resolve().parent
core = here.parents[1] / 'Sources' / 'YNXBrowserCore'
source = core / 'RoutedProductionQualification.swift'
combined = out / source.name
combined.write_bytes(source.read_bytes() + b'\n' + (here / 'CaptureRetirementOverlapProbe.swift').read_bytes())
others = sorted(p for p in core.glob('*.swift') if p != source)
binary = out / 'CaptureRetirementOverlapProbe'
# The Swift driver on macOS requires a short temporary pathname for its IPC socket.
with tempfile.TemporaryDirectory(prefix='ynx-q-', dir='/private/tmp') as short:
    scratch = out / 'tmp'
    scratch.mkdir()
    tmp = Path(short) / 't'
    tmp.symlink_to(scratch, target_is_directory=True)
    env = dict(os.environ, TMPDIR=str(tmp) + '/')
    command = ['xcrun', 'swiftc', '-swift-version', '6', '-parse-as-library',
               '-module-name', 'YNXBrowserCore', '-j', '1', '-target', platform.machine() + '-apple-macosx14.0',
               '-module-cache-path', str(out / 'cache'), *others, combined, '-o', binary]
    subprocess.run(command, env=env, timeout=150, check=True)
    subprocess.run([binary], env=env, timeout=12, check=True)
