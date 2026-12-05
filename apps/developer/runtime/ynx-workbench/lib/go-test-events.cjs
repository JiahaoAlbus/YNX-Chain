'use strict';

// A go test -json consumer, not an execution or terminal owner. A test's
// output is only returned after that exact package/test reports failure.
// Output from a failed test can also contain ordinary t.Log context.
function createGoTestEvents() {
  const active = new Map(); let size = 0, overflow = false, saturated = false, finished = false;
  return {
    get degraded() { return overflow; },
    accept(event) {
      if (finished || !event || typeof event !== 'object' ||
          typeof event.Package !== 'string' || !event.Package || typeof event.Test !== 'string' || !event.Test ||
          event.Package.length > 1024 || event.Test.length > 1024) return [];
      const key = JSON.stringify([event.Package, event.Test]);
      if (event.Action === 'output' && typeof event.Output === 'string') {
        if (!active.has(key)) {
          if (saturated || active.size >= 256) { overflow = true; saturated = true; return []; }
          active.set(key, '');
        }
        const previous = active.get(key); if (previous === null) return [];
        const nextSize = Buffer.byteLength(event.Output);
        if (size + nextSize > 262144) { size -= Buffer.byteLength(previous); active.set(key, null); overflow = true; return []; }
        size += nextSize; active.set(key, previous + event.Output);
        return [];
      }
      if (!['pass', 'skip', 'fail'].includes(event.Action)) return [];
      const output = active.get(key); active.delete(key); if (typeof output === 'string') size -= Buffer.byteLength(output);
      if (!active.size) saturated = false;
      if (typeof output !== 'string') return [];
      if (event.Action !== 'fail') return [];
      const diagnostics = [];
      for (const line of output.split(/\r?\n/)) {
        const match = /^\s+([^\u0000-\u001f\u007f]+\.go):(\d+):\s+(.*)$/.exec(line);
        if (!match) continue;
        const number = Number(match[2]);
        if (!Number.isSafeInteger(number) || number < 1) continue;
        diagnostics.push({ package: event.Package, test: event.Test, file: match[1], line: number, message: match[3] });
      }
      // Go's test2json reports panic frames separately from t.Error output.
      // Only a failed test with a recognisable goroutine stack admits frames;
      // the task backend still confines each resulting path to the project.
      const panic = /^panic: ([^\r\n]*)/m.exec(output);
      const afterPanic = panic ? output.slice(panic.index + panic[0].length) : '';
      const goroutine = /^goroutine \d+ \[[^\r\n]+\]:/m.exec(afterPanic);
      if (panic && goroutine) {
        const afterHeader = afterPanic.slice(goroutine.index + goroutine[0].length);
        const next = /^goroutine \d+ \[[^\r\n]+\]:/m.exec(afterHeader);
        const primary = next ? afterHeader.slice(0, next.index) : afterHeader;
        for (const line of primary.split(/\r?\n/)) {
          const match = /^\t([^\u0000-\u001f\u007f]+\.go):(\d+)(?:\s+\+0x[0-9a-f]+)?\s*$/.exec(line);
          if (!match) continue;
          const number = Number(match[2]);
          if (!Number.isSafeInteger(number) || number < 1) continue;
          diagnostics.push({ package: event.Package, test: event.Test, file: match[1], line: number, message: 'panic: '+panic[1] });
        }
      }
      return diagnostics;
    },
    // Truncated, cancelled, or otherwise unfinished tests are not failures.
    finish() { finished = true; active.clear(); size = 0; return []; },
  };
}
// Converts go test's JSON stream back into terminal text without launching or
// owning the process. Callers must bind this instance to one original task.
function createGoTestJsonStream() {
  const parser = createGoTestEvents(); let pending = '', degraded = false, invalid = false, raw = false, ended = false;
  const result = (output, diagnostics = []) => ({ output, diagnostics, degraded });
  return {
    write(chunk) {
      if (ended || typeof chunk !== 'string') throw Error('Invalid Go test output stream.');
      if (raw) return result(chunk);
      pending += chunk; let output = '', index; const diagnostics = [];
      while ((index = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, index + 1); pending = pending.slice(index + 1);
        if (line.length > 1048576) { degraded = true; raw = true; output += line + pending; pending = ''; break; }
        let event;
        try { event = JSON.parse(line); }
        catch { degraded = true; invalid = true; output += line; continue; }
        if (!event || typeof event !== 'object' || Array.isArray(event) || typeof event.Action !== 'string') { degraded = true; invalid = true; output += line; continue; }
        if (typeof event.Output === 'string') output += event.Output;
        if (!invalid) { diagnostics.push(...parser.accept(event)); if (parser.degraded) degraded = true; }
      }
      if (pending.length > 1048576) { degraded = true; raw = true; output += pending; pending = ''; }
      return result(output, diagnostics);
    },
    finish() {
      if (ended) throw Error('Go test output stream already ended.');
      ended = true; parser.finish(); if (pending) degraded = true;
      const tail = pending; pending = ''; return result(tail);
    },
  };
}
module.exports = { createGoTestEvents, createGoTestJsonStream };
