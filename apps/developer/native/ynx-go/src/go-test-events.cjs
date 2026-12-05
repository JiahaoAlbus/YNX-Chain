'use strict';

// A go test -json consumer, not an execution or terminal owner. A test's
// output is only returned after that exact package/test reports failure.
// Output from a failed test can also contain ordinary t.Log context.
function createGoTestEvents() {
  const active = new Map(); let size = 0, overflow = false, finished = false;
  const abandon = () => { overflow = true; active.clear(); size = 0; };
  return {
    accept(event) {
      if (finished || overflow || !event || typeof event !== 'object' ||
          typeof event.Package !== 'string' || !event.Package || typeof event.Test !== 'string' || !event.Test ||
          event.Package.length > 1024 || event.Test.length > 1024) return [];
      const key = JSON.stringify([event.Package, event.Test]);
      if (event.Action === 'output' && typeof event.Output === 'string') {
        if (!active.has(key)) {
          if (active.size >= 256) { abandon(); return []; }
          active.set(key, '');
        }
        size += Buffer.byteLength(event.Output);
        if (size > 262144) { abandon(); return []; }
        active.set(key, active.get(key) + event.Output);
        return [];
      }
      if (!['pass', 'skip', 'fail'].includes(event.Action)) return [];
      const output = active.get(key) || ''; active.delete(key); size -= Buffer.byteLength(output);
      if (event.Action !== 'fail') return [];
      const diagnostics = [];
      for (const line of output.split(/\r?\n/)) {
        const match = /^\s+([^\u0000-\u001f\u007f]+\.go):(\d+):\s+(.*)$/.exec(line);
        if (!match) continue;
        const number = Number(match[2]);
        if (!Number.isSafeInteger(number) || number < 1) continue;
        diagnostics.push({ package: event.Package, test: event.Test, file: match[1], line: number, message: match[3] });
      }
      return diagnostics;
    },
    // Truncated, cancelled, or otherwise unfinished tests are not failures.
    finish() { finished = true; active.clear(); size = 0; return []; },
  };
}
module.exports = { createGoTestEvents };
