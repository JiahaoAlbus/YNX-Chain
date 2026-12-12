#!/usr/bin/env python3
"""Exact ordinary Settings actions with isolated modal/system boundaries."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import signal
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--output', type=Path, required=True)
args = parser.parse_args()
out = args.output.resolve()
out.mkdir(mode=0o700, parents=True, exist_ok=False)
(out / 'tmp').mkdir(mode=0o700)
source = HERE.parents[1] / 'Sources/YNXBrowserNative/main.swift'
raw = source.read_bytes()


def block(text, signature):
    start = text.index(signature)
    end = text.index('{', start) + 1
    depth = 1
    while depth:
        depth += (text[end] == '{') - (text[end] == '}')
        end += 1
    return text[start:end]


signatures = ['@objc private func showSettings()', '@objc private func openRouteFilterSetup()']
methods = [block(raw.decode(), signature) for signature in signatures]
actual = 'import AppKit\nextension ActualSettingsController {\n' + '\n'.join(methods) + '''
    func showSettingsFixture() {
        let button = NSButton(title: "Settings", target: self, action: #selector(showSettings))
        button.performClick(nil)
    }
    func openSetupFixture() {
        let button = NSButton(title: "Route Filter Setup…", target: self, action: #selector(openRouteFilterSetup))
        button.performClick(nil)
    }
}
'''
(out / 'Actual.swift').write_text(actual)
(out / 'Probe.swift').write_bytes((HERE / 'BrowserSettingsProbe.swift').read_bytes())
(out / 'controller.swift').write_bytes(raw)
(out / 'driver.py').write_bytes(Path(__file__).read_bytes())
processes = []


def run(name, argv, timeout):
    child = subprocess.Popen(argv, env=owned_env,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
    timed_out = False
    try:
        stdout, stderr = child.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        os.killpg(child.pid, signal.SIGTERM)
        try:
            stdout, stderr = child.communicate(timeout=2)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            stdout, stderr = child.communicate()
    (out / (name + '.stdout')).write_bytes(stdout)
    (out / (name + '.stderr')).write_bytes(stderr)
    processes.append({'name': name, 'pid': child.pid, 'exit': child.returncode,
                      'timedOut': timed_out, 'reaped': child.poll() is not None})
    return child.returncode, stdout


with tempfile.TemporaryDirectory(prefix='ynx-settings-', dir='/tmp') as temporary:
    alias = Path(temporary) / 'work'
    alias.symlink_to(out)
    owned_env = dict(os.environ, TMPDIR=str(alias / 'tmp'))
    code, _ = run('compile', ['/usr/bin/xcrun', 'swiftc', '-swift-version', '6', '-j', '1',
                             '-parse-as-library', '-module-cache-path', str(alias / 'module-cache'),
                             str(alias / 'Probe.swift'), str(alias / 'Actual.swift'), '-o', str(alias / 'probe')], 45)
    observed = None
    if code == 0:
        code, stdout = run('probe', [str(alias / 'probe')], 15)
        for line in stdout.decode().splitlines():
            if line.startswith('RESULT '):
                observed = json.loads(line[7:])
drift = any(block(source.read_text(), signature) != method for signature, method in zip(signatures, methods))
result = {
    'status': 'PASS' if code == 0 and observed and observed['status'] == 'PASS' and not drift else 'FAIL',
    'sourceSHA256': hashlib.sha256(raw).hexdigest(),
    'methodSHA256': {s: hashlib.sha256(m.encode()).hexdigest() for s, m in zip(signatures, methods)},
    'probeSHA256': hashlib.sha256((out / 'Probe.swift').read_bytes()).hexdigest(),
    'selectedMethodDrift': drift, 'processes': processes, 'observed': observed,
    'scope': 'Exact ordinary Settings/action bodies; actual NSButton dispatch; modal choice, window gate and route setup helper are test doubles. No actual setup app or system preference acceptance.',
    'systemSetupRequests': 'ISOLATED_STUB_ONLY', 'network': 'NOT_RUN', 'visibleGUI': False,
    'personalProfile': 'NOT_ACCESSED',
}
(out / 'RESULT.json').write_text(json.dumps(result, indent=2) + '\n')
print(json.dumps(result))
raise SystemExit(0 if result['status'] == 'PASS' else 1)
