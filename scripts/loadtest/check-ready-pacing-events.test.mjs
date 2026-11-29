import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {checkReadyPacingEvents} from './check-ready-pacing-events.mjs';

const pkg = 'github.com/JiahaoAlbus/YNX-Chain/cmd/ynx-consensus-perf-client';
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
const children = ['nan', 'positive-infinity', 'negative-infinity', 'zero', 'negative-zero', 'negative', 'smallest-positive', 'above-plan-bound', 'sub-nanosecond-interval'];
const event = (Action, Test) => ({Action, Package: pkg, ...(Test ? {Test} : {})});
const encode = rows => Buffer.from(rows.map(row => JSON.stringify(row)).join('\n') + '\n');
function complete() {
  const rows = [{Action:'build-output', ImportPath:`${pkg}.test`, Output:'linker diagnostic\n'}, event('start'), {...event('output'), Output: 'go test started\n'}];
  for (const name of top) {
    rows.push(event('run', name), {...event('output', name), Output: `=== RUN   ${name}\n`});
    if (name === 'TestReadyCadenceIntervalRateBoundaries') {
      for (const child of children) {
        const id = `${name}/${child}`;
        rows.push(event('run', id), event('pass', id));
      }
    }
    rows.push(event('pass', name));
  }
  rows.push({...event('output'), Output: 'PASS\n'}, event('pass'));
  return rows;
}

test('accepts exactly twelve top-level and nine subtest lifecycles', () => {
  assert.deepEqual(checkReadyPacingEvents(encode(complete()), 0), {package: pkg, topPassed: 12, subtestsPassed: 9, skipped: 0});
});

test('accepts correctly typed build output interleaved with tests and without attribution', () => {
  const rows = complete();
  rows.splice(4, 0, {Action:'build-output', ImportPath:'', Output:'diagnostic during test\n'});
  rows.push({Action:'build-output', ImportPath:'', Output:'late diagnostic\n'});
  assert.equal(checkReadyPacingEvents(encode(rows), 0).topPassed, 12);
});

test('rejects build-output with missing or incorrectly typed fields', () => {
  const build = {Action:'build-output', ImportPath:'', Output:'diagnostic\n'};
  const mutations = [
    x => delete x.ImportPath, x => {x.ImportPath = null;}, x => {x.ImportPath = 0;},
    x => delete x.Output, x => {x.Output = null;}, x => {x.Output = 42;},
    x => {x.Package = pkg;}, x => {x.Test = top[0];},
  ];
  for (const mutate of mutations) {
    const changed = {...build}; mutate(changed);
    assert.throws(() => checkReadyPacingEvents(encode([changed, ...complete()]), 0), /invalid Go build output/);
  }
});

test('rejects missing, duplicate, unknown, skipped and failed test events', () => {
  const rows = complete(), first = top[0];
  const missing = rows.filter(row => row.Test !== first);
  const missingSpan = rows.filter(row => row.Test !== 'TestReadyPacingOfferPlanSpan');
  const duplicateRun = [...rows.slice(0, 4), event('run', first), ...rows.slice(4)];
  const duplicateSpan = [...rows.slice(0, -1), event('run', 'TestReadyPacingOfferPlanSpan'), rows.at(-1)];
  const duplicatePass = [...rows.slice(0, -1), event('pass', first), rows.at(-1)];
  const extra = [...rows.slice(0, -1), event('run', 'TestUnselected'), rows.at(-1)];
  const skipped = rows.map(row => row.Test === first && row.Action === 'pass' ? {...row, Action: 'skip'} : row);
  const failed = rows.map(row => row.Test === first && row.Action === 'pass' ? {...row, Action: 'fail'} : row);
  for (const changed of [missing, missingSpan, duplicateRun, duplicateSpan, duplicatePass, extra, skipped, failed]) {
    assert.throws(() => checkReadyPacingEvents(encode(changed), 0));
  }
});

test('rejects wrong package, missing or duplicate package lifecycle and trailing events', () => {
  const rows = complete();
  const wrongPackage = rows.map(row => row.Test === top[0] ? {...row, Package: 'other/package'} : row);
  const duplicateStart = [...rows.slice(0, 2), event('start'), ...rows.slice(2)];
  for (const changed of [wrongPackage, rows.filter(row => row.Action !== 'start'), rows.slice(0, -1), duplicateStart, [...rows, event('output')]]) {
    assert.throws(() => checkReadyPacingEvents(encode(changed), 0));
  }
});

test('requires rate children to run and pass within their parent', () => {
  const rows = complete(), parent = 'TestReadyCadenceIntervalRateBoundaries';
  const missingChild = rows.filter(row => row.Test !== `${parent}/nan`);
  const parentPassIndex = rows.findIndex(row => row.Test === parent && row.Action === 'pass');
  const premature = [...rows.slice(0, parentPassIndex), event('pass', `${parent}/extra`), ...rows.slice(parentPassIndex)];
  const reordered = [...rows];
  const startIndex = reordered.findIndex(row => row.Test === parent && row.Action === 'run');
  const childIndex = reordered.findIndex(row => row.Test === `${parent}/nan` && row.Action === 'run');
  [reordered[startIndex], reordered[childIndex]] = [reordered[childIndex], reordered[startIndex]];
  for (const changed of [missingChild, premature, reordered]) assert.throws(() => checkReadyPacingEvents(encode(changed), 0));
});

test('rejects malformed, truncated and duplicate-field event streams', () => {
  const raw = encode(complete());
  assert.throws(() => checkReadyPacingEvents(raw.subarray(0, -1), 0), /truncated/);
  assert.throws(() => checkReadyPacingEvents(Buffer.from([0xff, 0x0a]), 0));
  assert.throws(() => checkReadyPacingEvents(Buffer.from('{bad}\n'), 0), /invalid Go JSON/);
  const duplicate = raw.toString().replace('"Action":"start"', '"Action":"start","\\u0041ction":"start"');
  assert.throws(() => checkReadyPacingEvents(Buffer.from(duplicate), 0), /duplicate event field/);
});

test('retains nonzero go exit before parsing event bytes', () => {
  assert.throws(() => checkReadyPacingEvents(Buffer.from('bad\n'), 7), /go test exit was 7/);
  assert.throws(() => checkReadyPacingEvents(encode(complete()), null), /go test exit/);
});

test('CLI reads bounded regular bytes and refuses nonzero exit and missing files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ynx-pacing-events-'));
  try {
    const file = path.join(dir, 'events.jsonl');
    fs.writeFileSync(file, encode(complete()), {mode: 0o600});
    const script = fileURLToPath(new URL('./check-ready-pacing-events.mjs', import.meta.url));
    const run = (target, code) => spawnSync(process.execPath, [script, target, code], {encoding: 'utf8', timeout: 5000});
    const success = run(file, '0');
    assert.equal(success.status, 0, success.stderr);
    assert.equal(JSON.parse(success.stdout).topPassed, 12);
    const nonzero = run(path.join(dir, 'absent'), '9');
    assert.notEqual(nonzero.status, 0);
    assert.match(nonzero.stderr, /go test exit was 9/);
    assert.notEqual(run(path.join(dir, 'absent'), '0').status, 0);
    assert.notEqual(run(dir, '0').status, 0);
    const link = path.join(dir, 'events-link');
    fs.symlinkSync(file, link);
    assert.notEqual(run(link, '0').status, 0);
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
});
