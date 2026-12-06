'use strict';

// A go test -json consumer, not an execution or terminal owner. Test output is
// attributed only after its failure; an unfinished panic stack is labelled as
// a process failure only after a package failure. Output can include t.Log.
function panicFrames(output, packageName, testName) {
  const diagnostics = [], seen = new Set(), panic = /^panic: ([^\r\n]*)/m.exec(output);
  const afterPanic = panic ? output.slice(panic.index + panic[0].length) : '';
  const goroutine = /^goroutine \d+ \[[^\r\n]+\]:/m.exec(afterPanic);
  if (!panic || !goroutine) return diagnostics;
  const afterHeader = afterPanic.slice(goroutine.index + goroutine[0].length);
  const next = /^goroutine \d+ \[[^\r\n]+\]:/m.exec(afterHeader);
  const primary = next ? afterHeader.slice(0, next.index) : afterHeader;
  for (const line of primary.split(/\r?\n/)) {
    const match = /^\t([^\u0000-\u001f\u007f]+\.go):(\d+)(?:\s+\+0x[0-9a-f]+)?\s*$/.exec(line);
    if (!match) continue;
    const number = Number(match[2]), key = JSON.stringify([match[1], number]);
    if (!Number.isSafeInteger(number) || number < 1 || seen.has(key)) continue;
    // Test processes can print text indistinguishable from a panic stack.
    // The failure is real, but its apparent source location is an inference.
    seen.add(key); diagnostics.push({ package: packageName, test: testName, file: match[1], line: number, message: 'panic: '+panic[1]+' (inferred from output; verify location)' });
  }
  return diagnostics;
}
function createGoTestEvents() {
  // Keep package output only until the first test starts. Afterwards it can
  // contain ordinary test logs and cannot prove an initialization panic.
  const active = new Map(), initialization = new Map(), postTestOutput = new Map();
  let size = 0, overflow = false, saturated = false, initializationSaturated = false, finished = false;
  return {
    get degraded() { return overflow; },
    accept(event) {
      if (finished || !event || typeof event !== 'object' || typeof event.Package !== 'string' || !event.Package || event.Package.length > 1024) return [];
      if (event.Test === undefined && ['pass', 'skip', 'fail'].includes(event.Action)) {
        const diagnostics = [], seen = new Set();
        const later = postTestOutput.get(event.Package); postTestOutput.delete(event.Package);
        // Output after tests begin can be ordinary printed text. Do not turn it
        // into a source marker, but disclose a possible process panic on failure.
        if (event.Action === 'fail' && later?.fatal) overflow = true;
        const initial = initialization.get(event.Package); initialization.delete(event.Package);
        if (typeof initial === 'string') {
          size -= Buffer.byteLength(initial);
          if (event.Action === 'fail' && /^fatal error: /m.test(initial)) overflow = true;
          if (event.Action === 'fail') for (const item of panicFrames(initial, event.Package, 'Go test process')) {
            const id = JSON.stringify([item.file, item.line, item.message]); if (!seen.has(id)) { seen.add(id); diagnostics.push(item); }
          }
        }
        for (const [key, output] of active) {
          const [packageName, testName] = JSON.parse(key);
          if (packageName !== event.Package) continue;
          active.delete(key); if (typeof output === 'string') size -= Buffer.byteLength(output);
          // Package failure can terminate a test without a per-test result.
          // Report the stack as a process failure, not a guessed test outcome.
          if (event.Action === 'fail' && testName.startsWith('Example')) { overflow = true; continue; }
          if (event.Action === 'fail' && typeof output === 'string') for (const item of panicFrames(output, event.Package, 'Go test process')) {
            const id = JSON.stringify([item.file, item.line, item.message]); if (!seen.has(id)) { seen.add(id); diagnostics.push(item); }
          }
        }
        if (!active.size) saturated = false;
        return diagnostics;
      }
      if (event.Test === undefined && event.Action === 'output' && typeof event.Output === 'string') {
        if (!initialization.has(event.Package)) {
          if (initializationSaturated || initialization.size >= 256) { initializationSaturated = true; overflow = true; return []; }
          initialization.set(event.Package, '');
        }
        const previous = initialization.get(event.Package);
        if (previous === true) {
          const prior = postTestOutput.get(event.Package) || { tail: '', fatal: false };
          const text = prior.tail + event.Output;
          const fatal = prior.fatal || /(?:^|\n)(?:panic: |fatal error: )/.test(text);
          // Retain only enough to recognise a fatal prefix split across events.
          const tail = text.length > 14 ? '~' + text.slice(-14) : text;
          postTestOutput.set(event.Package, { tail, fatal });
          return [];
        }
        if (typeof previous !== 'string') return [];
        const nextSize = Buffer.byteLength(event.Output);
        if (size + nextSize > 262144) { size -= Buffer.byteLength(previous); initialization.set(event.Package, null); overflow = true; return []; }
        size += nextSize; initialization.set(event.Package, previous + event.Output); return [];
      }
      if (typeof event.Test !== 'string' || !event.Test || event.Test.length > 1024) return [];
      if (!initialization.has(event.Package)) {
        if (initializationSaturated || initialization.size >= 256) { initializationSaturated = true; overflow = true; }
        else initialization.set(event.Package, true);
      } else {
        const previous = initialization.get(event.Package);
        if (typeof previous === 'string') size -= Buffer.byteLength(previous);
        initialization.set(event.Package, true);
      }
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
      const diagnostics = [], example = event.Test.startsWith('Example'); let previous;
      // An example's got/want body is arbitrary program output, not testing.T
      // diagnostics; it may itself contain strings resembling file locations.
      for (const line of example ? [] : output.split(/\r?\n/)) {
        // Go's testing package indents subsequent lines of one log by an
        // additional four spaces. Keep them with their original location,
        // even if a continuation itself resembles another file location.
        if (previous && line.startsWith('        ')) { previous.message += '\n' + line.slice(8); continue; }
        const match = /^\s+([^\u0000-\u001f\u007f]+\.go):(\d+):\s+(.*)$/.exec(line);
        if (!match) { previous = undefined; continue; }
        const number = Number(match[2]);
        if (!Number.isSafeInteger(number) || number < 1) { previous = undefined; continue; }
        previous = { package: event.Package, test: event.Test, file: match[1], line: number, message: match[3] }; diagnostics.push(previous);
      }
      // Go's test2json reports panic frames separately from t.Error output.
      // Only a failed test with a recognisable goroutine stack admits frames;
      // the task backend still confines each resulting path to the project.
      if (!example) diagnostics.push(...panicFrames(output, event.Package, event.Test));
      // Go's example-output mismatch reports got/want but no source line.
      // Preserve the terminal output and disclose that Problems is incomplete
      // rather than inventing a file or silently reporting complete coverage.
      if (!diagnostics.length && example) overflow = true;
      return diagnostics;
    },
    // Truncated, cancelled, or otherwise unfinished tests are not failures.
    finish() { finished = true; active.clear(); initialization.clear(); postTestOutput.clear(); size = 0; return []; },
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
