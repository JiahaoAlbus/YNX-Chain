"""One retained same-source guard invocation after natural resource recovery."""
from pathlib import Path
import hashlib
import json
import subprocess
import sys
import time

scope = Path(__file__).resolve().parent
recovery = json.loads((scope / 'RESOURCE-RECOVERY-RESULT.json').read_text())
if recovery['status'] != 'STABLE_ORIGINAL_THRESHOLDS':
    raise RuntimeError('Original memory/pressure thresholds have not stabilized')
if (scope / 'exact-build').exists() or (scope / 'normal-build').exists():
    raise RuntimeError('Producer state already exists; inspect instead of rerunning')
argv = [sys.executable, str(scope / 'build-exact-candidate.py'), 'run']
with (scope / 'guard-attempt-2.stdout').open('xb') as out, (scope / 'guard-attempt-2.stderr').open('xb') as err:
    child = subprocess.Popen(argv, stdout=out, stderr=err)
    start = {'argv': argv, 'PID': child.pid, 'startedAtEpoch': time.time(),
             'phase': 'GUARD_PREFLIGHT_OR_RUN',
             'sourceManifestSHA256': hashlib.sha256((scope / 'SOURCE-INPUTS.json').read_bytes()).hexdigest()}
    (scope / 'GUARD-ATTEMPT-2-START.json').write_text(json.dumps(start, indent=2) + '\n')
    print(json.dumps(start), flush=True)
    code = child.wait()
terminal = {**start, 'originalWait': code, 'reaped': True, 'finishedAtEpoch': time.time()}
result = scope / 'exact-build/RESULT.json'
if result.is_file():
    terminal['result'] = {'path': str(result), 'sha256': hashlib.sha256(result.read_bytes()).hexdigest()}
    terminal['data'] = json.loads(result.read_text())
else:
    terminal['phase'] = 'PREFLIGHT_EXIT_NO_PRODUCER_RESULT'
(scope / 'GUARD-ATTEMPT-2-TERMINAL.json').write_text(json.dumps(terminal, indent=2) + '\n')
print(json.dumps(terminal), flush=True)
raise SystemExit(code)
