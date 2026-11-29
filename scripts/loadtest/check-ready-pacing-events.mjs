import fs from 'node:fs';
import {pathToFileURL} from 'node:url';

const packageName = 'github.com/JiahaoAlbus/YNX-Chain/cmd/ynx-consensus-perf-client';
const top = [
  'TestReadyPacerRelativeRetainsPreviousSchedule',
  'TestReadyPacerShortJitterRetainsCadence',
  'TestReadyPacerLongStallDiscardsMissedSlots',
  'TestReadyPacerCatchupIsBounded',
  'TestReadyPacerRejectsInvalidModeAndInterval',
  'TestReadyCadenceIntervalRateBoundaries',
  'TestReadyPoolDirectCallRejectsCadenceAbovePlanBound',
  'TestReadyPacingOfferPlanSpan',
  'TestReadyPacingWaitRejectsCancelledContext',
  'TestReadyPacingWaitStopsOnCancellation',
  'TestReadyPacingOptionsRejectIncompatibleModes',
  'TestReadyPacingPreCancelledPoolClosesQueues',
];
const rateParent = 'TestReadyCadenceIntervalRateBoundaries';
const rateChildren = ['nan', 'positive-infinity', 'negative-infinity', 'zero', 'negative-zero', 'negative', 'smallest-positive', 'above-plan-bound', 'sub-nanosecond-interval'].map(x => `${rateParent}/${x}`);
const expected = new Set([...top, ...rateChildren]);

function requireValue(value, message) { if (!value) throw Error(message); }

// JSON.parse accepts duplicate keys. Reject duplicate top-level event fields,
// including escaped spellings, before consuming the parsed event.
function rejectDuplicateFields(line) {
  const seen = new Set();
  let depth = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      const start = i++;
      for (; i < line.length; i++) {
        if (line[i] === '\\') { i++; continue; }
        if (line[i] === '"') break;
      }
      requireValue(i < line.length, 'unterminated JSON string');
      let j = i + 1;
      while (j < line.length && /\s/.test(line[j])) j++;
      if (depth === 1 && line[j] === ':') {
        const key = JSON.parse(line.slice(start, i + 1));
        requireValue(!seen.has(key), `duplicate event field: ${key}`);
        seen.add(key);
      }
    } else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') depth--;
  }
}

export function checkReadyPacingEvents(raw, exitCode) {
  requireValue(Number.isSafeInteger(exitCode) && exitCode === 0, `go test exit was ${String(exitCode)}`);
  requireValue(raw instanceof Uint8Array && raw.length > 0 && raw.length <= 8 * 1024 * 1024, 'event bytes absent or outside bound');
  const text = new TextDecoder('utf-8', {fatal: true}).decode(raw);
  requireValue(text.endsWith('\n'), 'event stream truncated');
  const states = new Map();
  let packageStarted = false, packagePassed = false;
  for (const line of text.slice(0, -1).split('\n')) {
    requireValue(line.length > 0, 'empty event line');
    let event;
    try { event = JSON.parse(line); } catch (error) { throw new Error('invalid Go JSON event', {cause: error}); }
    requireValue(event !== null && typeof event === 'object' && !Array.isArray(event), 'invalid Go event object');
    rejectDuplicateFields(line);
    // Go 1.26 can interleave build and test events; an unattributed build
    // diagnostic has an empty ImportPath and does not count as a test event.
    if (event.Action === 'build-output') {
      requireValue(event.Package === undefined && event.Test === undefined &&
        typeof event.ImportPath === 'string' && typeof event.Output === 'string', 'invalid Go build output');
      continue;
    }
    requireValue(event.Package === packageName, 'unexpected Go package');
    const action = event.Action, name = event.Test;
    requireValue(typeof action === 'string' && (name === undefined || typeof name === 'string'), 'invalid event fields');
    requireValue(!packagePassed, 'event after package PASS');
    if (action === 'start') {
      requireValue(name === undefined && !packageStarted, 'duplicate or invalid package start');
      packageStarted = true;
    } else if (action === 'output') {
      requireValue(packageStarted && typeof event.Output === 'string', 'invalid Go output');
      if (name !== undefined) requireValue(states.get(name) === 'run', 'output outside a test run');
    } else if (action === 'run') {
      requireValue(packageStarted && expected.has(name) && !states.has(name), 'unexpected or duplicate test run');
      if (name.includes('/')) requireValue(states.get(rateParent) === 'run', 'subtest outside parent');
      states.set(name, 'run');
    } else if (action === 'pass' && name !== undefined) {
      requireValue(states.get(name) === 'run', 'unexpected or duplicate test PASS');
      if (name === rateParent) requireValue(rateChildren.every(child => states.get(child) === 'pass'), 'missing or unfinished rate subtest');
      states.set(name, 'pass');
    } else if (action === 'pass') {
      requireValue(packageStarted && states.size === expected.size && [...expected].every(name => states.get(name) === 'pass'), 'package PASS before all expected tests');
      packagePassed = true;
    } else {
      throw Error(`unexpected Go test action: ${String(action)}`);
    }
  }
  requireValue(packageStarted && packagePassed && states.size === expected.size, 'complete Go package PASS missing');
  return {package: packageName, topPassed: top.length, subtestsPassed: rateChildren.length, skipped: 0};
}

function readBounded(path) {
  const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  let primary;
  try {
    const before = fs.fstatSync(fd);
    requireValue(before.isFile() && before.size > 0 && before.size <= 8 * 1024 * 1024, 'event file is not bounded regular data');
    const chunks = [];
    let count = 0;
    while (count <= before.size) {
      const b = Buffer.allocUnsafe(Math.min(65536, before.size + 1 - count));
      if (!b.length) break;
      const n = fs.readSync(fd, b, 0, b.length, null);
      if (!n) break;
      count += n;
      chunks.push(b.subarray(0, n));
    }
    const after = fs.fstatSync(fd), named = fs.lstatSync(path);
    const identity = s => [s.dev, s.ino, s.mode, s.nlink, s.size, s.mtimeMs, s.ctimeMs].join(':');
    requireValue(count === before.size && !named.isSymbolicLink() && identity(before) === identity(after) && identity(after) === identity(named), 'event file changed during read');
    return Buffer.concat(chunks, count);
  } catch (error) {
    primary = error;
    throw error;
  } finally {
    try { fs.closeSync(fd); }
    catch (error) {
      if (!primary) throw error;
      primary.message += `; event file close UNKNOWN: ${error.name}`;
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    requireValue(process.argv.length === 4 && /^(0|[1-9][0-9]*)$/.test(process.argv[3]), 'usage: check-ready-pacing-events.mjs <jsonl> <exitcode>');
    const exitCode = Number(process.argv[3]);
    requireValue(Number.isSafeInteger(exitCode) && exitCode === 0, `go test exit was ${process.argv[3]}`);
    console.log(JSON.stringify(checkReadyPacingEvents(readBounded(process.argv[2]), exitCode)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
