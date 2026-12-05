'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, createHash, timingSafeEqual } = require('node:crypto');
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const validExit = (code, signal) => (Number.isInteger(code) && code >= 0 && code <= 255 && signal === null) || (code === null && typeof signal === 'string' && /^SIG[A-Z0-9]+$/.test(signal));
const validLog = value => value && typeof value === 'object' && !Array.isArray(value) && (value.status === 'unavailable' && Object.keys(value).sort().join(',') === 'status' || ['complete', 'truncated'].includes(value.status) && Object.keys(value).sort().join(',') === 'bytes,sha256,status' && Number.isSafeInteger(value.bytes) && value.bytes >= 0 && value.bytes <= 8 * 1024 * 1024 && (value.status !== 'truncated' || value.bytes === 8 * 1024 * 1024) && /^[a-f0-9]{64}$/.test(value.sha256 || ''));
const fault = message => Error(`${message} Original TypeScript task data was retained.`);
const recordChanged = () => Object.assign(fault('TypeScript task record changed.'), { code: 'YNX_TS_RECORD_CHANGED' });
const versionNumber = value => typeof value === 'string' && /^(?:0|-?[1-9][0-9]{0,31})$/.test(value);
const validSourceVersion = value => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join(',') === 'ctimeNs,mtimeNs,size' && versionNumber(value.size) && !value.size.startsWith('-') && versionNumber(value.mtimeNs) && versionNumber(value.ctimeNs);
const inside = (root, child) => { const relative = path.relative(root, child); return !!relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative); };
const MAX_INPUT_MANIFEST = 32768, MAX_INTENT_BYTES = 131072;

// Only this project-bound profile is used. An absent record reports absence;
// it is never evidence about tasks dispatched by an older runtime.
function createTsOperationJournal(env = process.env) {
  const root = env.YNX_LOCAL_WORKSPACE, profile = env.YNX_LOCAL_PROFILE, projectId = env.YNX_LOCAL_PROJECT_ID;
  function parseInputs(value) {
    if (typeof value !== 'string' || Buffer.byteLength(value) > MAX_INPUT_MANIFEST) throw fault('Original TypeScript project input identities are unavailable.');
    let inputs;try { inputs = require('./ts-compile.cjs').parseProjectInputs(value); } catch { throw fault('Original TypeScript project input identities are unavailable.'); }
    if (!Array.isArray(inputs) || inputs.some(input => !inside(root, input.realFile))) throw fault('Original TypeScript project input identities are unavailable.');
    return inputs;
  }
  function verifyInputs(value) {
    for (const input of parseInputs(value)) {
      let resolved, stat;try { resolved=fs.realpathSync(input.path);stat=fs.lstatSync(input.realFile,{bigint:true}); } catch { throw fault('Original TypeScript project input changed.'); }
      if (resolved!==input.realFile || !stat.isFile() || stat.isSymbolicLink() || ['dev','ino','mode','size','mtimeNs','ctimeNs'].some(key=>stat[key]!==input.identity[key])) throw fault('Original TypeScript project input changed.');
    }
  }
  function privateDirectory(directory) {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o077) || fs.realpathSync(directory) !== directory) throw fault('Unsafe TypeScript task storage.');
    return stat;
  }
  function syncDirectory(directory) { const fd = fs.openSync(directory, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
  function privateFile(file, allowedLinks = 1, maxBytes = 16384) {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.nlink !== allowedLinks || stat.size > maxBytes) throw fault('Unsafe TypeScript task record.');
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const same = opened => opened.isFile() && opened.uid === process.getuid() && !(opened.mode & 0o077) && opened.nlink === allowedLinks && opened.size <= maxBytes && ['dev','ino','mode','size','mtimeMs','ctimeMs'].every(key => opened[key] === stat[key]);
      if (!same(fs.fstatSync(fd))) throw recordChanged();
      const bytes = fs.readFileSync(fd, 'utf8');
      if (!same(fs.fstatSync(fd))) throw recordChanged();
      return JSON.parse(bytes);
    }
    finally { fs.closeSync(fd); }
  }
  function scope(create, allowUnavailableWorkspace = false) {
    if (typeof process.getuid !== 'function' || env.YNX_WORKSPACE_MODE !== 'local' || env.YNX_CORE_WORKSPACE || env.YNX_CORE_SESSION_ID || env.YNX_LOCAL_WORKSPACE !== root || env.YNX_LOCAL_PROFILE !== profile || env.YNX_LOCAL_PROJECT_ID !== projectId || env.THEIA_CONFIG_DIR !== profile || !UUID.test(projectId || '') || !path.isAbsolute(root || '') || !path.isAbsolute(profile || '') || path.resolve(root) !== root || path.resolve(profile) !== profile || fs.realpathSync(profile) !== profile || inside(root, profile) || inside(profile, root) || root === profile) throw fault('TypeScript project binding is unavailable.');
    try {
      if (fs.realpathSync(root) !== root) throw fault('TypeScript project binding is unavailable.');
      const workspace = fs.lstatSync(root); if (!workspace.isDirectory() || workspace.isSymbolicLink() || workspace.uid !== process.getuid()) throw fault('Unsafe TypeScript project.');
    } catch (error) {
      // Only the already-claimed original owner may record its observed exit
      // without an available project path. New starts and normal reads still
      // require the original workspace, and the private binding is checked below.
      if (!allowUnavailableWorkspace || !['ENOENT', 'EACCES'].includes(error.code)) throw error;
    }
    privateDirectory(profile);
    const bindingPath = path.join(profile, 'ynx-local-project.json'), bindingStat = fs.lstatSync(bindingPath);
    if (!bindingStat.isFile() || bindingStat.isSymbolicLink() || bindingStat.uid !== process.getuid() || (bindingStat.mode & 0o077) || ![1, 2].includes(bindingStat.nlink) || bindingStat.size > 16384) throw fault('Unsafe TypeScript project binding.');
    if (bindingStat.nlink === 2) {
      let peers = 0;
      for (const name of fs.readdirSync(profile)) {
        if (!/^\.binding-[a-f0-9-]{36}$/.test(name)) continue;
        const peer = fs.lstatSync(path.join(profile, name));
        if (peer.dev === bindingStat.dev && peer.ino === bindingStat.ino && peer.isFile() && !peer.isSymbolicLink() && peer.nlink === 2 && peer.uid === bindingStat.uid && (peer.mode & 0o777) === (bindingStat.mode & 0o777) && fs.realpathSync(path.join(profile,name)) === path.join(profile,name)) peers++;
      }
      if (peers !== 1) throw fault('TypeScript project binding has an unknown hardlink.');
    }
    const binding = privateFile(bindingPath, bindingStat.nlink);
    if (binding.schemaVersion !== 1 || binding.workspace !== root || binding.profile !== profile || binding.projectId !== projectId) throw fault('TypeScript project binding changed.');
    const directory = path.join(profile, 'ynx-ts-operations-v1');
    if (create) { try { fs.mkdirSync(directory, { mode: 0o700 }); syncDirectory(profile); } catch (error) { if (error.code !== 'EEXIST') throw error; } }
    try { privateDirectory(directory); } catch (error) { if (!create && error.code === 'ENOENT') return undefined; throw error; }
    return directory;
  }
  function writeExclusive(file, value) {
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  }
  function matches(value) { return value?.version === 1 && value.projectId === projectId && value.workspace === root && UUID.test(value.request || ''); }
  function readAt(active) {
    try { privateDirectory(active); } catch (error) { if (error.code === 'ENOENT') return { state: 'no_record' }; throw error; }
    let intent;
    try { intent = privateFile(path.join(active, 'intent.json'), 1, MAX_INTENT_BYTES); }
    catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return { state: 'unknown' }; throw error; }
    if (!matches(intent) || typeof intent.output !== 'string' || path.dirname(intent.output) !== root || !/^\.ynx-ts-run-[A-Za-z0-9]{6}$/.test(path.basename(intent.output)) || typeof intent.source !== 'string' || !inside(root, intent.source) || path.resolve(intent.source) !== intent.source || !Number.isSafeInteger(intent.outputDevice) || !Number.isSafeInteger(intent.outputInode) || !Number.isSafeInteger(intent.sourceDevice) || !Number.isSafeInteger(intent.sourceInode) || intent.sourceVersion !== undefined && !validSourceVersion(intent.sourceVersion)) return { state: 'unknown' };
    if (intent.projectInputs !== undefined) { try { if (!validSourceVersion(intent.sourceVersion)) throw Error('Missing source version'); parseInputs(intent.projectInputs); } catch { return { state: 'unknown' }; } }
    let outputState = 'changed', outputError;
    try { const stat = fs.lstatSync(intent.output); if (stat.isDirectory() && !stat.isSymbolicLink() && stat.uid === process.getuid() && fs.realpathSync(intent.output) === intent.output && stat.dev === intent.outputDevice && stat.ino === intent.outputInode) outputState = 'same'; }
    catch (error) {
      if (error.code === 'ENOENT') outputState = 'missing';
      else { outputState = 'unknown'; outputError = typeof error.code === 'string' ? error.code : 'UNKNOWN'; }
    }
    const output = { outputState, ...(outputError ? { outputError } : {}) };
    let end, owner;
    try { end = privateFile(path.join(active, 'end.json')); }
    catch (error) { if (['ENOENT','YNX_TS_RECORD_CHANGED'].includes(error.code) || error instanceof SyntaxError) return { state: 'unknown', intent, ...output }; throw error; }
    try { owner = privateFile(path.join(active, 'owner.json')); } catch (error) { if (['ENOENT','YNX_TS_RECORD_CHANGED'].includes(error.code) || error instanceof SyntaxError) return { state: 'unknown', intent, ...output }; throw error; }
    if (!matches(end) || end.request !== intent.request || end.outcome !== 'exited' || owner.request !== intent.request || !Number.isSafeInteger(owner.pid) || owner.pid <= 1 || !/^[a-f0-9]{64}$/.test(owner.capabilityHash || '') || end.ownerPid !== owner.pid || end.ownerHash !== owner.capabilityHash || !validExit(end.code, end.signal) || end.log !== undefined && !validLog(end.log) || end.liveOutputOmitted !== undefined && end.liveOutputOmitted !== true) return { state: 'unknown', intent, ...output };
    return { state: 'exited', intent, end, ...output };
  }
  function read() {
    const directory = scope(false); return directory ? readAt(path.join(directory, 'active')) : { state: 'no_record' };
  }
  function readRequest(request) {
    if (!UUID.test(request || '')) throw fault('Invalid TypeScript operation identity.');
    return readRequestAt(request, scope(false));
  }
  function readRequestAt(request, directory, allowUnavailableWorkspace = false) {
    if (!directory) return { state: 'no_record' };
    const result = readAt(path.join(directory, 'active'));
    // A damaged active record cannot be attributed to another request.
    if (result.state !== 'no_record' && (!result.intent || result.intent.request === request)) return result;
    // Revalidate the original project binding before crossing from an active
    // record to archived history; a prior read does not authorize a new one.
    if (scope(false, allowUnavailableWorkspace) !== directory) throw fault('TypeScript project binding changed.');
    const completed = path.join(directory, 'completed');
    try { privateDirectory(completed); } catch (error) { if (error.code === 'ENOENT') return { state: 'no_record' }; throw error; }
    const holder = path.join(completed, request);
    try { privateDirectory(holder); } catch (error) { if (error.code === 'ENOENT') return { state: 'no_record' }; throw error; }
    const archived = readAt(path.join(holder, 'original'));
    // An incomplete archive reservation is UNKNOWN, never an empty history.
    if (archived.state === 'no_record' || archived.intent?.request !== request) return { state: 'unknown' };
    return archived;
    // No match is not proof that the original operation never started.
    return { state: 'no_record' };
  }
  // This separate read-only path cannot admit, archive, or retire a task.
  // Absence of the workspace also cannot establish the output's identity.
  function inspectUnavailableRequest(request) {
    if (!UUID.test(request || '')) throw fault('Invalid TypeScript operation identity.');
    try { fs.realpathSync(root); throw fault('Original TypeScript workspace is available; use the normal inspection.'); }
    catch (error) { if (!['ENOENT', 'EACCES'].includes(error.code)) throw error; }
    const result = readRequestAt(request, scope(false, true), true);
    return result.intent ? { ...result, outputState: 'unknown', outputError: 'WORKSPACE_UNAVAILABLE' } : result;
  }
  function prepare(request, output, source, projectInputs) {
    if (!UUID.test(request || '') || typeof output !== 'string' || !inside(root, output) || path.dirname(output) !== root || !/^\.ynx-ts-run-[A-Za-z0-9]{6}$/.test(path.basename(output)) || fs.realpathSync(output) !== output) throw fault('Invalid TypeScript operation identity.');
    const outputStat = fs.lstatSync(output); if (!outputStat.isDirectory() || outputStat.isSymbolicLink() || outputStat.uid !== process.getuid()) throw fault('Unsafe TypeScript output.');
    if (typeof source !== 'string' || !inside(root, source) || fs.realpathSync(source) !== source) throw fault('Invalid TypeScript source.');
    const sourceStat = fs.lstatSync(source); if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) throw fault('Unsafe TypeScript source.');
    if (![sourceStat.dev, sourceStat.ino, outputStat.dev, outputStat.ino].every(Number.isSafeInteger)) throw fault('TypeScript source or output identity cannot be recorded safely.');
    const sourceVersionStat = fs.lstatSync(source, { bigint: true });
    if (!sourceVersionStat.isFile() || sourceVersionStat.isSymbolicLink() || sourceVersionStat.dev !== BigInt(sourceStat.dev) || sourceVersionStat.ino !== BigInt(sourceStat.ino)) throw fault('Original TypeScript source changed.');
    const sourceVersion = { size: String(sourceVersionStat.size), mtimeNs: String(sourceVersionStat.mtimeNs), ctimeNs: String(sourceVersionStat.ctimeNs) };
    if (!validSourceVersion(sourceVersion)) throw fault('TypeScript source version cannot be recorded safely.');
    if (projectInputs !== undefined) verifyInputs(projectInputs);
    const intent = { version: 1, projectId, workspace: root, request, output, outputDevice: outputStat.dev, outputInode: outputStat.ino, source, sourceDevice: sourceStat.dev, sourceInode: sourceStat.ino, sourceVersion, ...(projectInputs === undefined ? {} : { projectInputs }) };
    if (Buffer.byteLength(JSON.stringify(intent)) > MAX_INTENT_BYTES) throw fault('TypeScript task input record is too large.');
    const directory = scope(true), active = path.join(directory, 'active');
    const completed = path.join(directory, 'completed');
    const rejectReused = () => {
      try { privateDirectory(completed); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
      const names = fs.readdirSync(completed);
      if (names.length > 4096) throw fault('TypeScript operation history exceeds the recovery limit.');
      for (const name of names) {
        if (!UUID.test(name)) throw fault('TypeScript operation history contains an unknown record.');
        const holder = path.join(completed, name); privateDirectory(holder);
        const previous = readAt(path.join(holder, 'original'));
        if (previous.state !== 'exited' || previous.intent.request !== name) throw fault('A previous TypeScript archive is unresolved.');
        if (name === request) throw fault('TypeScript operation identity was already used.');
      }
    };
    rejectReused();
    try { fs.mkdirSync(active, { mode: 0o700 }); } catch (error) { if (error.code === 'EEXIST') throw fault('A previous TypeScript operation is unresolved.'); throw error; }
    syncDirectory(directory);
    // Keep a reservation if an archive appeared during this operation; do not
    // erase a possibly concurrent original to make the next launch pass.
    rejectReused();
    writeExclusive(path.join(active, 'intent.json'), intent); syncDirectory(active); return intent;
  }
  function claim(request) {
    const result = read(); if (result.state !== 'unknown' || !result.intent || result.intent.request !== request) throw fault('TypeScript owner does not match the original operation.');
    for (const [name, dev, ino] of [[result.intent.source,result.intent.sourceDevice,result.intent.sourceInode],[result.intent.output,result.intent.outputDevice,result.intent.outputInode]]) {
      const stat = fs.lstatSync(name); if (stat.isSymbolicLink() || fs.realpathSync(name) !== name || stat.dev !== dev || stat.ino !== ino) throw fault('Original TypeScript source or output changed.');
    }
    if (result.intent.sourceVersion) {
      const stat = fs.lstatSync(result.intent.source, { bigint: true }), version = result.intent.sourceVersion;
      if (!stat.isFile() || stat.isSymbolicLink() || stat.dev !== BigInt(result.intent.sourceDevice) || stat.ino !== BigInt(result.intent.sourceInode) || String(stat.size) !== version.size || String(stat.mtimeNs) !== version.mtimeNs || String(stat.ctimeNs) !== version.ctimeNs) throw fault('Original TypeScript source changed.');
    }
    if (result.intent.projectInputs !== undefined) verifyInputs(result.intent.projectInputs);
    const capability = randomBytes(32).toString('hex'), active = path.join(scope(false), 'active');
    writeExclusive(path.join(active, 'owner.json'), { request, pid: process.pid, capabilityHash: createHash('sha256').update(capability).digest('hex') }); syncDirectory(active);
    return { capability, intent: result.intent };
  }
  function recordObservedExit(request, capability, code, signal, log, liveOutputOmitted = false) {
    const directory = scope(false, true);
    const result = directory ? readAt(path.join(directory, 'active')) : { state: 'no_record' };
    if (result.state !== 'unknown' || !result.intent || result.intent.request !== request) throw fault('TypeScript exit does not match the original operation.');
    if (!validExit(code, signal) || log !== undefined && !validLog(log) || typeof liveOutputOmitted !== 'boolean') throw fault('Invalid TypeScript process exit.');
    if (scope(false, true) !== directory) throw fault('TypeScript project binding changed.');
    const active = path.join(directory, 'active');
    const owner = privateFile(path.join(active, 'owner.json'));
    if (owner.request !== request || owner.pid !== process.pid || !/^[a-f0-9]{64}$/.test(capability || '') || !/^[a-f0-9]{64}$/.test(owner.capabilityHash || '') || !timingSafeEqual(Buffer.from(createHash('sha256').update(capability).digest('hex'),'hex'),Buffer.from(owner.capabilityHash,'hex'))) throw fault('TypeScript exit owner is not the original process.');
    writeExclusive(path.join(active, 'end.json'), { version: 1, projectId, workspace: root, request, outcome: 'exited', ownerPid: owner.pid, ownerHash: owner.capabilityHash, code, signal, ...(log === undefined ? {} : { log }), ...(liveOutputOmitted ? { liveOutputOmitted: true } : {}) }); syncDirectory(active);
  }
  function archiveExited(request) {
    if (!UUID.test(request || '')) throw fault('Invalid TypeScript operation identity.');
    const directory = scope(false); if (!directory) throw fault('Original TypeScript operation is unavailable.');
    const active = path.join(directory, 'active'), before = readAt(active);
    if (before.state !== 'exited' || before.intent.request !== request || before.outputState !== 'same') throw fault('Original TypeScript exit or output identity is unresolved.');
    const original = privateDirectory(active), lock = path.join(active, '.archive');
    try { fs.mkdirSync(lock, { mode: 0o700 }); } catch (error) { if (error.code === 'EEXIST') throw fault('Original TypeScript archive is unresolved.'); throw error; }
    syncDirectory(active);
    const after = readAt(active), current = privateDirectory(active);
    if (after.state !== 'exited' || after.intent.request !== request || after.outputState !== 'same' || current.dev !== original.dev || current.ino !== original.ino) throw fault('Original TypeScript operation changed before archive.');
    const completed = path.join(directory, 'completed');
    try { fs.mkdirSync(completed, { mode: 0o700 }); syncDirectory(directory); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    privateDirectory(completed); const holder = path.join(completed, request);
    // Exclusive holder creation prevents replacing any existing history.
    try { fs.mkdirSync(holder, { mode: 0o700 }); } catch (error) { if (error.code === 'EEXIST') throw fault('Original TypeScript archive already exists.'); throw error; }
    syncDirectory(completed);
    fs.renameSync(active, path.join(holder, 'original')); syncDirectory(directory); syncDirectory(holder); syncDirectory(completed);
  }
  return { read, readRequest, inspectUnavailableRequest, prepare, claim, recordObservedExit, archiveExited };
}
module.exports = { createTsOperationJournal };
