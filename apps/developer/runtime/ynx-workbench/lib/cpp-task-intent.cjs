'use strict';
const fs = require('node:fs');
const { join, isAbsolute, resolve, relative, dirname, basename } = require('node:path');
const { createHash, randomBytes } = require('node:crypto');
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const PROCESS_OWNER_NONCE = randomBytes(32).toString('hex');
const MAX_TERMINAL_INPUT_RECORDS = 65536;
const MAX_TERMINAL_INPUT_LOG_BYTES = 32 * 1024 * 1024;
const retained = message => Error(message + ' The original C/C++ task record was retained.');
const outside = path => path === '..' || path.startsWith('../') || isAbsolute(path);

// A record is committed before task dispatch. Neither an empty task snapshot
// nor a new host session can establish that this request never reached Theia.
// A partial write or interrupted cleanup intentionally stays blocked.
function createCppTaskIntent(env) {
  const local = env.YNX_WORKSPACE_MODE === 'local';
  const workspace = local ? env.YNX_LOCAL_WORKSPACE : env.YNX_CORE_WORKSPACE;
  const profile = local ? env.YNX_LOCAL_PROFILE : env.THEIA_CONFIG_DIR;
  const session = env.YNX_CORE_SESSION_ID;
  const projectId = local ? env.YNX_LOCAL_PROJECT_ID : createHash('sha256').update(JSON.stringify([workspace, profile])).digest('hex');
  let identities; const terminalInputIds = new Map();
  function privateDirectory(path) {
    const stat = fs.lstatSync(path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o077) || fs.realpathSync(path) !== path) throw retained('Unsafe project task storage.');
  }
  function syncDirectory(path) { const fd = fs.openSync(path, 'r'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); } }
  function directory(create = true) {
    const bindingMatches = local
      ? env.YNX_WORKSPACE_MODE === 'local' && !env.YNX_CORE_WORKSPACE && !env.YNX_CORE_SESSION_ID && env.YNX_LOCAL_WORKSPACE === workspace && env.YNX_LOCAL_PROFILE === profile && env.YNX_LOCAL_PROJECT_ID === projectId && UUID.test(projectId || '')
      : env.YNX_WORKSPACE_MODE !== 'local' && !env.YNX_LOCAL_WORKSPACE && !env.YNX_LOCAL_PROFILE && !env.YNX_LOCAL_PROJECT_ID && env.YNX_CORE_WORKSPACE === workspace && env.YNX_CORE_SESSION_ID === session && UUID.test(session || '') && dirname(workspace || '') === dirname(profile || '') && basename(workspace || '') === 'workspace' && basename(profile || '') === 'profile';
    if (!bindingMatches || env.THEIA_CONFIG_DIR !== profile || !isAbsolute(workspace || '') || !isAbsolute(profile || '') || resolve(workspace) !== workspace || resolve(profile) !== profile || fs.realpathSync(workspace) !== workspace || fs.realpathSync(profile) !== profile || !outside(relative(workspace, profile)) || !outside(relative(profile, workspace))) throw retained('C/C++ task project binding is unavailable.');
    privateDirectory(profile);
    const workspaceStat = fs.lstatSync(workspace);
    if (!workspaceStat.isDirectory() || workspaceStat.isSymbolicLink() || workspaceStat.uid !== process.getuid()) throw retained('Unsafe project workspace.');
    let stat;
    if (local) {
      const bindingPath = join(profile, 'ynx-local-project.json'); stat = fs.lstatSync(bindingPath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o077) || ![1, 2].includes(stat.nlink) || stat.size > 16384 || fs.realpathSync(bindingPath) !== bindingPath) throw retained('Unsafe project binding.');
      if (stat.nlink === 2) {
        let peers = 0;
        for (const name of fs.readdirSync(profile)) {
          if (!/^\.binding-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(name)) continue;
          const path = join(profile, name), peer = fs.lstatSync(path);
          if (peer.dev !== stat.dev || peer.ino !== stat.ino) continue;
          if (!peer.isFile() || peer.isSymbolicLink() || peer.uid !== stat.uid || (peer.mode & 0o777) !== (stat.mode & 0o777) || peer.nlink !== 2 || fs.realpathSync(path) !== path) throw retained('Unsafe project binding peer.');
          peers++;
        }
        if (peers !== 1) throw retained('Project binding has an unknown hardlink.');
      }
      const fd = fs.openSync(bindingPath, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      let binding; try { const live = fs.fstatSync(fd); if (live.dev !== stat.dev || live.ino !== stat.ino) throw retained('Project binding changed.'); binding = JSON.parse(fs.readFileSync(fd, 'utf8')); } finally { fs.closeSync(fd); }
      if (binding.schemaVersion !== 1 || binding.workspace !== workspace || binding.profile !== profile || binding.projectId !== projectId) throw retained('C/C++ task project binding changed.');
    }
    const dir = join(profile, 'ynx-cpp-task-intent-v1');
    if (create) try { fs.mkdirSync(dir, { mode: 0o700 }); syncDirectory(profile); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    privateDirectory(dir);
    const now = [workspaceStat, fs.lstatSync(profile), fs.lstatSync(dir), ...(stat ? [stat] : [])].map(value => `${value.dev}:${value.ino}`);
    if (identities && identities.some((value, index) => value !== now[index])) throw retained('C/C++ task storage identity changed.');
    identities ||= now;
    return dir;
  }
  function assertClear() {
    const dir = directory();
    try { fs.lstatSync(join(dir, 'active')); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
    try { recoverFinished(dir); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    try { fs.lstatSync(join(dir, 'active')); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
    let detail = '';
    try {
      const intent = readPrivate(join(dir, 'active', 'intent.json'));
      if (UUID.test(intent.request || '') && matches(intent, intent.request)) {
        detail = ` Request: ${intent.request}.`;
        for (const folder of ['backend-failures', 'failures']) {
          let failure; try { failure = readPrivate(join(dir, folder, intent.request + '.json'), 2 * 1024 * 1024); } catch { continue; }
          if (matches(failure, intent.request) && typeof failure.message === 'string') { detail += ` First failure: ${failure.message.slice(0, 2048)}`; break; }
        }
      }
    } catch {} // A damaged record stays blocked even when it cannot be displayed.
    throw retained('A previous C/C++ task has an unresolved start or completion. Check its original terminal.' + detail);
  }
  function readPrivate(path, limit = 16384) {
    const stat = fs.lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.nlink !== 1 || stat.size > limit) throw retained('Unsafe C/C++ task record.');
    const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try { const live = fs.fstatSync(fd); if (live.dev !== stat.dev || live.ino !== stat.ino) throw retained('C/C++ task record changed.'); return JSON.parse(fs.readFileSync(fd, 'utf8')); } finally { fs.closeSync(fd); }
  }
  function matches(value, request) { return value?.version === 1 && value.projectId === projectId && value.workspace === workspace && value.request === request; }
  function recoverFinished(dir) {
    const active = join(dir, 'active'); privateDirectory(active);
    let intent, history;
    try {
      intent = readPrivate(join(active, 'intent.json'));
      if (!UUID.test(intent.request || '') || !matches(intent, intent.request)) return;
      history = readPrivate(join(dir, 'history', intent.request + '.json'));
      if (!matches(history, intent.request) || history.outcome !== 'ended') return;
    } catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return; throw error; }
    const recovery = join(active, '.recovery'), lock = join(active, '.finish');
    try { fs.mkdirSync(recovery, { mode: 0o700 }); } catch (error) { if (error.code === 'EEXIST' || error.code === 'ENOENT') return; throw error; }
    let resume = false;
    try {
      try { privateDirectory(lock); } catch (error) { if (error.code === 'ENOENT') { resume = true; return; } throw error; }
      let owner;
      try { owner = readPrivate(join(lock, 'owner.json')); } catch (error) { if (error.code === 'ENOENT' || error instanceof SyntaxError) return; throw error; }
      if (owner.request !== intent.request || !Number.isSafeInteger(owner.pid) || owner.pid <= 1) return;
      try { process.kill(owner.pid, 0); return; } catch (error) { if (error.code !== 'ESRCH') return; }
      // Serialize stale-lock removal: another recovery must not remove a new
      // finisher's lock after observing the old process exit.
      fs.unlinkSync(join(lock, 'owner.json')); fs.rmdirSync(lock); syncDirectory(active); resume = true;
    } finally {
      fs.rmdirSync(recovery);
      if (resume) finish(intent.request);
    }
  }
  function archive(directoryPath, name, value) {
    const dir = directory();
    const target = join(dir, directoryPath);
    try { fs.mkdirSync(target, { mode: 0o700 }); syncDirectory(dir); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    privateDirectory(target);
    const path = join(target, name), bytes = JSON.stringify(value);
    let fd;
    try { fd = fs.openSync(path, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const stat = fs.lstatSync(path);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o077) || stat.nlink !== 1 || stat.size > 2 * 1024 * 1024) throw retained('Unsafe archived C/C++ task record.');
      const existing = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try { const live = fs.fstatSync(existing); if (live.dev !== stat.dev || live.ino !== stat.ino || fs.readFileSync(existing, 'utf8') !== bytes) throw retained('Archived C/C++ task record differs.'); } finally { fs.closeSync(existing); }
      return;
    }
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    syncDirectory(target);
  }
  function recordError(folder, request, error) {
    if (!UUID.test(request || '')) throw retained('Invalid C/C++ task request.');
    const dir = directory(); let intent;
    try { intent = readPrivate(join(dir, 'active', 'intent.json')); }
    catch (failure) { if (failure.code !== 'ENOENT') throw failure; intent = readPrivate(join(dir, 'retired', request, 'intent.json')); }
    if (!matches(intent, request)) intent = readPrivate(join(dir, 'retired', request, 'intent.json'));
    if (!matches(intent, request)) throw retained('C/C++ task failure does not match the original request.');
    const name = typeof error?.name === 'string' ? error.name : 'Error';
    const message = typeof error?.message === 'string' ? error.message : String(error);
    if (Buffer.byteLength(name) + Buffer.byteLength(message) > 1024 * 1024) throw retained('C/C++ task failure exceeds the journal capacity.');
    archive(folder, request + '.json', { version: 1, projectId, workspace, request, name, message });
  }
  const recordFailure = (request, error) => recordError('failures', request, error);
  const recordBackendFailure = (request, error) => recordError('backend-failures', request, error);
  function prepare(request) {
    if (!UUID.test(request)) throw retained('Invalid C/C++ task request.');
    const dir = directory(), active = join(dir, 'active');
    try { fs.mkdirSync(active, { mode: 0o700 }); } catch (error) { if (error.code === 'EEXIST') throw retained('A previous C/C++ task is unresolved.'); throw error; }
    syncDirectory(dir);
    // Never let an old completion or first cause become evidence for a new
    // request, even if an identifier is accidentally reused by a caller.
    for (const path of [join(dir, 'history', request + '.json'), join(dir, 'failures', request + '.json'), join(dir, 'backend-failures', request + '.json'), join(dir, 'retired', request)]) {
      try { fs.lstatSync(path); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      fs.rmdirSync(active); syncDirectory(dir); throw retained('C/C++ task request identity was already used.');
    }
    const path = join(active, 'intent.json'), fd = fs.openSync(path, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeFileSync(fd, JSON.stringify({ version: 1, projectId, workspace, request })); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    syncDirectory(active);
  }
  function assertPrepared(request) {
    if (!UUID.test(request || '')) throw retained('Invalid C/C++ task request.');
    const active = join(directory(false), 'active'); privateDirectory(active);
    if (!matches(readPrivate(join(active, 'intent.json')), request)) throw retained('C/C++ task does not match the original request.');
  }
  function claimSupervisor(request) {
    if (!UUID.test(request || '')) throw retained('Invalid C/C++ task request.');
    const active = join(directory(), 'active'); privateDirectory(active);
    if (!matches(readPrivate(join(active, 'intent.json')), request)) throw retained('C/C++ supervisor does not match the original request.');
    const claim = join(active, 'supervisor');
    try { fs.mkdirSync(claim, { mode: 0o700 }); } catch (error) { if (error.code === 'EEXIST') throw retained('The original C/C++ task already has a supervisor.'); throw error; }
    syncDirectory(active);
    const fd = fs.openSync(join(claim, 'owner.json'), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeFileSync(fd, JSON.stringify({ request, pid: process.pid, ownerNonce: PROCESS_OWNER_NONCE })); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    syncDirectory(claim);
  }
  function recordSupervisedTarget(request, pid) {
    if (!UUID.test(request || '') || !Number.isSafeInteger(pid) || pid <= 1) throw retained('Invalid C/C++ supervised child identity.');
    const active = join(directory(), 'active'), claim = join(active, 'supervisor'); privateDirectory(active); privateDirectory(claim);
    if (!matches(readPrivate(join(active, 'intent.json')), request)) throw retained('C/C++ supervised child does not match the original request.');
    const owner = readPrivate(join(claim, 'owner.json'));
    if (owner.request !== request || owner.pid !== process.pid || owner.ownerNonce !== PROCESS_OWNER_NONCE) throw retained('C/C++ supervisor ownership changed.');
    const fd = fs.openSync(join(claim, 'target.json'), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
    // The PID is an observation made by its live parent, never an authority to
    // signal a historical process or infer completion after a restart.
    try { fs.writeFileSync(fd, JSON.stringify({ request, supervisorPid: process.pid, pid })); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    syncDirectory(claim);
  }
  function terminalLocation(ipc, socketName) {
    const root = `/private/tmp/yi-${process.getuid()}`;
    if (!local || process.platform !== 'darwin' || typeof ipc !== 'string' || dirname(ipc) !== root || !/^[a-f0-9]{8}-[A-Za-z0-9]{6}$/.test(basename(ipc)) || !/^cpp-[a-f0-9]{16}\.sock$/.test(socketName || '') || Buffer.byteLength(join(ipc, socketName)) > 103) throw retained('Invalid original C/C++ terminal location.');
    privateDirectory(root); privateDirectory(ipc);
    return join(ipc, socketName);
  }
  function publishTerminal(request, { ipc, socketName, token }) {
    if (!UUID.test(request || '') || !/^[a-f0-9]{64}$/.test(token || '')) throw retained('Invalid original C/C++ terminal capability.');
    const dir = directory(), active = join(dir, 'active'), claim = join(active, 'supervisor');
    privateDirectory(active); privateDirectory(claim);
    if (!matches(readPrivate(join(active, 'intent.json')), request)) throw retained('C/C++ terminal does not match the original request.');
    const owner = readPrivate(join(claim, 'owner.json'));
    if (owner.request !== request || owner.pid !== process.pid || owner.ownerNonce !== PROCESS_OWNER_NONCE) throw retained('C/C++ terminal supervisor ownership changed.');
    const socket = terminalLocation(ipc, socketName), stat = fs.lstatSync(socket);
    if (!stat.isSocket() || stat.isSymbolicLink() || stat.uid !== process.getuid()) throw retained('Original C/C++ terminal socket is unsafe.');
    initializeTerminalInputJournal(request);
    archive('terminals', request + '.json', { version: 1, projectId, workspace, request, ipc, socketName, token, inputJournalVersion: 4 });
  }
  function terminalAcknowledged(request, token) {
    if (!UUID.test(request || '') || !/^[a-f0-9]{64}$/.test(token || '')) throw retained('Invalid original C/C++ terminal.');
    assertTerminalInputSettled(request, true, token);
    archive('terminal-closed', request + '.json', { version: 1, projectId, workspace, request, outcome: 'acknowledged' });
  }
  function terminalInputOwner(request) {
    if (!UUID.test(request || '')) throw retained('Invalid original C/C++ terminal input identity.');
    const dir = directory(); let task = join(dir, 'active');
    try { if (!matches(readPrivate(join(task, 'intent.json')), request)) task = join(dir, 'retired', request); }
    catch (error) { if (error.code !== 'ENOENT') throw error; task = join(dir, 'retired', request); }
    privateDirectory(task); const claim = join(task, 'supervisor'); privateDirectory(claim);
    if (!matches(readPrivate(join(task, 'intent.json')), request)) throw retained('Terminal input does not match the original task.');
    const owner = readPrivate(join(claim, 'owner.json'));
    if (owner.request !== request || owner.pid !== process.pid || owner.ownerNonce !== PROCESS_OWNER_NONCE) throw retained('Terminal input supervisor ownership changed.');
    return dir;
  }
  function initializeTerminalInputJournal(request) {
    const dir = terminalInputOwner(request), root = join(dir, 'terminal-input'), inputs = join(root, request);
    for (const [path, parent] of [[root, dir], [inputs, root]]) {
      try { fs.mkdirSync(path, { mode: 0o700 }); syncDirectory(parent); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      privateDirectory(path);
    }
    if (fs.readdirSync(inputs).length) throw retained('Original terminal input journal already exists.');
    const fd = fs.openSync(join(inputs, 'events.log'), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600); let stat;
    try { stat = fs.fstatSync(fd, { bigint: true }); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    syncDirectory(inputs);
    archive('terminal-input-journals', request + '.json', { version: 1, projectId, workspace, request, inputJournalVersion: 4, device: String(stat.dev), inode: String(stat.ino) });
    terminalInputIds.set(request, { ids: new Set(), pending: new Set(), size: 0, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs });
  }
  function terminalLogStat(fd, marker) {
    const stat = fs.fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.uid !== BigInt(process.getuid()) || (stat.mode & 0o077n) || stat.nlink !== 1n || stat.size > BigInt(MAX_TERMINAL_INPUT_LOG_BYTES) || String(stat.dev) !== marker.device || String(stat.ino) !== marker.inode) throw retained('Original terminal input file identity changed.');
    return stat;
  }
  function appendTerminalInput(path, marker, state, id, confirmed) {
    if (confirmed ? !state.pending.has(id) : state.ids.has(id)) throw retained('Terminal input identity was reused or is not pending; the input was not sent.');
    const line = `${confirmed ? 'C' : 'I'} ${id}\n`;
    // Reserve space for every outstanding confirmation before dispatching a
    // new input; a full log must not strand an already accepted receipt.
    if (!confirmed && state.size + Buffer.byteLength(line) * (state.pending.size + 2) > MAX_TERMINAL_INPUT_LOG_BYTES) throw Object.assign(retained('Terminal input history is full; the input was not sent.'), { code: 'YNX_TERMINAL_INPUT_LIMIT' });
    const fd = fs.openSync(path, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_NOFOLLOW);
    try { const stat = terminalLogStat(fd, marker); if (stat.size !== BigInt(state.size) || stat.mtimeNs !== state.mtimeNs || stat.ctimeNs !== state.ctimeNs) throw retained('Original terminal input log changed.'); fs.writeFileSync(fd, line); fs.fsyncSync(fd); const after = terminalLogStat(fd, marker); if (after.size !== stat.size + BigInt(Buffer.byteLength(line))) throw retained('Original terminal input log changed.'); state.mtimeNs = after.mtimeNs; state.ctimeNs = after.ctimeNs; } finally { fs.closeSync(fd); }
    state.size += Buffer.byteLength(line); if (confirmed) state.pending.delete(id); else { state.ids.add(id); state.pending.add(id); }
  }
  function assertTerminalLogSettled(path, marker, state) {
    const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const before = terminalLogStat(fd, marker);
      if (state && (before.size !== BigInt(state.size) || before.mtimeNs !== state.mtimeNs || before.ctimeNs !== state.ctimeNs)) throw retained('Original terminal input log changed.');
      const recordSize = 39, size = Number(before.size);
      if (size % recordSize) throw retained('Original terminal input log is incomplete.');
      const buffer = Buffer.allocUnsafe(recordSize * 1024), seen = new Set(), pending = new Set();
      for (let position = 0; position < size;) {
        const length = Math.min(buffer.length, size - position); let used = 0;
        while (used < length) { const count = fs.readSync(fd, buffer, used, length - used, null); if (!count) throw retained('Original terminal input log changed.'); used += count; }
        for (let offset = 0; offset < length; offset += recordSize) {
          const line = buffer.toString('latin1', offset, offset + recordSize), op = line.slice(0, 2), id = line.slice(2, -1);
          if (line[recordSize - 1] !== '\n' || !UUID.test(id)) throw retained('Original terminal input log is invalid.');
          if (op === 'I ' && !seen.has(id)) { seen.add(id); pending.add(id); }
          else if (op === 'C ' && pending.has(id)) pending.delete(id);
          else throw retained('Original terminal input log is invalid.');
        }
        position += length;
      }
      const after = terminalLogStat(fd, marker);
      if (after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) throw retained('Original terminal input log changed.');
      if (pending.size) throw retained('Original terminal input outcome is unknown.');
    } finally { fs.closeSync(fd); }
  }
  function readTerminalInput(path, request, id, version) {
    const stat = fs.lstatSync(path, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== BigInt(process.getuid()) || (stat.mode & 0o077n) || stat.nlink !== 1n || stat.size > 16384n) throw retained('Unsafe terminal input record.');
    const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let bytes;
    try { const live = fs.fstatSync(fd, { bigint: true }); if (live.dev !== stat.dev || live.ino !== stat.ino || live.size !== stat.size) throw retained('Original terminal input changed.'); bytes = fs.readFileSync(fd, 'utf8'); const after = fs.fstatSync(fd, { bigint: true }); if (after.size !== live.size || after.mtimeNs !== live.mtimeNs || after.ctimeNs !== live.ctimeNs) throw retained('Original terminal input changed.'); } finally { fs.closeSync(fd); }
    const parts = bytes.split('\n');
    if (parts.length > 2 || parts.length === 2 && parts[1] !== 'confirmed') throw retained('Original terminal input confirmation is incomplete.');
    let value; try { value = JSON.parse(parts[0]); } catch { throw retained('Original terminal input is damaged.'); }
    if (!matches(value, request) || value.inputId !== id) throw retained('Original terminal input identity changed.');
    if (version === 3 && (value.device !== String(stat.dev) || value.inode !== String(stat.ino))) throw retained('Original terminal input file identity changed.');
    return { stat, confirmed: parts.length === 2 };
  }
  function terminalInputRecord(request, id, confirmed) {
    if (!UUID.test(id || '')) throw retained('Invalid original C/C++ terminal input identity.');
    const dir = terminalInputOwner(request), marker = readPrivate(join(dir, 'terminal-input-journals', request + '.json'));
    if (!matches(marker, request) || marker.inputJournalVersion !== 4) throw retained('Original terminal input journal is unavailable.');
    privateDirectory(join(dir, 'terminal-input')); privateDirectory(join(dir, 'terminal-input', request));
    const state = terminalInputIds.get(request);
    if (!state) throw retained('Original terminal input journal was not initialized by this supervisor.');
    appendTerminalInput(join(dir, 'terminal-input', request, 'events.log'), marker, state, id, confirmed);
  }
  function assertTerminalInputSettled(request, requirePublication = false, token) {
    if (!UUID.test(request || '')) throw retained('Invalid original C/C++ terminal.');
    const dir = directory(), root = join(dir, 'terminal-input'), inputs = join(root, request); let names, marker;
    try { privateDirectory(join(dir, 'terminal-input-journals')); marker = readPrivate(join(dir, 'terminal-input-journals', request + '.json')); privateDirectory(root); privateDirectory(inputs); names = fs.readdirSync(inputs); }
    catch (error) { if (error.code === 'ENOENT') throw retained('Original terminal input journal is unavailable.'); throw error; }
    if (!matches(marker, request) || ![1, 2, 3, 4].includes(marker.inputJournalVersion)) throw retained('Original terminal input journal is unavailable.');
    let published; try { published = readPrivate(join(dir, 'terminals', request + '.json')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (published && (!matches(published, request) || published.inputJournalVersion !== marker.inputJournalVersion)) throw retained('Original terminal input journal version changed.');
    if (marker.inputJournalVersion === 4) {
      if (names.length !== 1 || names[0] !== 'events.log') throw retained('Original terminal input log is unavailable.');
      assertTerminalLogSettled(join(inputs, 'events.log'), marker, terminalInputIds.get(request));
    } else {
      if (names.length > MAX_TERMINAL_INPUT_RECORDS) throw retained('Terminal input history exceeds the recovery limit.');
      for (const name of names) {
        const id = name.slice(0, -5);
        if (!name.endsWith('.json') || !UUID.test(id)) throw retained('Original terminal input history is invalid.');
        if (marker.inputJournalVersion >= 2) { if (!readTerminalInput(join(inputs, name), request, id, marker.inputJournalVersion).confirmed) throw retained('Original terminal input outcome is unknown.'); continue; }
        const original = readPrivate(join(inputs, name));
        if (!matches(original, request) || original.inputId !== id) throw retained('Original terminal input identity changed.');
        let confirmed;
        try { const root = join(dir, 'terminal-input-confirmed'); privateDirectory(root); privateDirectory(join(root, request)); confirmed = readPrivate(join(root, request, name)); }
        catch (error) { if (error.code === 'ENOENT') throw retained('Original terminal input outcome is unknown.'); throw error; }
        if (!matches(confirmed, request) || confirmed.inputId !== id) throw retained('Original terminal input confirmation changed.');
      }
    }
    if (requirePublication && (!published || !/^[a-f0-9]{64}$/.test(token || '') || published.token !== token)) throw retained('Original terminal publication is unavailable.');
    if (requirePublication) terminalInputOwner(request);
  }
  // This is only a warning predicate. A false result does not establish that
  // the original terminal or its task has completed.
  function terminalInputNeedsReview(request) {
    try { terminalInputOwner(request); if (!terminalInputIds.has(request)) return true; assertTerminalInputSettled(request); return false; } catch { return true; }
  }
  function listTerminals() {
    const dir = directory(), terminals = join(dir, 'terminals'); let names;
    try { privateDirectory(terminals); names = fs.readdirSync(terminals); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    if (names.length > 4096) throw retained('C/C++ terminal history exceeds the recovery limit.');
    const result = [];
    for (const name of names) {
      if (!name.endsWith('.json') || !UUID.test(name.slice(0, -5))) throw retained('C/C++ terminal history contains an unexpected record.');
      const request = name.slice(0, -5), value = readPrivate(join(terminals, name));
      if (!matches(value, request) || !/^[a-f0-9]{64}$/.test(value.token || '')) throw retained('C/C++ terminal history is invalid.');
      let done; try { done = readPrivate(join(dir, 'terminal-closed', name)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (done) { if (!matches(done, request) || done.outcome !== 'acknowledged') throw retained('C/C++ terminal acknowledgement is invalid.'); continue; }
      // A missing original session is an unavailable record, not evidence of
      // completion. Retain its identity so the UI can report the first cause.
      let firstFailure, firstFailureUnavailable = false;
      for (const folder of ['backend-failures', 'failures']) {
        try {
          const parent = join(dir, folder); privateDirectory(parent);
          const failure = readPrivate(join(parent, name), 2 * 1024 * 1024);
          if (!matches(failure, request) || typeof failure.message !== 'string') throw retained('Original task failure record is invalid.');
          firstFailure = failure.message.slice(0, 2048); break;
        } catch (error) { if (error.code === 'ENOENT') continue; firstFailureUnavailable = true; break; }
      }
      result.push({ ...value, ...(firstFailure !== undefined ? { firstFailure } : {}), ...(firstFailureUnavailable ? { firstFailureUnavailable: true } : {}) });
    }
    return result;
  }
  // This is an observation of the original supervisor's retired record, not
  // permission to rerun or to execute any output associated with it.
  function inspectSupervisedCompletion(request) {
    if (!UUID.test(request || '')) throw retained('Invalid C/C++ task request.');
    try {
      const dir = directory(false), retired = join(dir, 'retired', request), supervisor = join(retired, 'supervisor');
      privateDirectory(retired); privateDirectory(supervisor);
      const intent = readPrivate(join(retired, 'intent.json'));
      const owner = readPrivate(join(supervisor, 'owner.json'));
      const target = readPrivate(join(supervisor, 'target.json'));
      const history = readPrivate(join(dir, 'history', request + '.json'));
      if (!matches(intent, request) || !matches(history, request) || history.outcome !== 'ended' ||
          owner.request !== request || !Number.isSafeInteger(owner.pid) || owner.pid <= 1 ||
          !/^[a-f0-9]{64}$/.test(owner.ownerNonce || '') || target.request !== request ||
          target.supervisorPid !== owner.pid || !Number.isSafeInteger(target.pid) || target.pid <= 1)
        throw retained('Original C/C++ completion identity differs.');
      const exit = history.exit;
      if (!exit || !(exit.code === null || Number.isInteger(exit.code) && exit.code >= 0 && exit.code <= 255) ||
          !(exit.signal === null || typeof exit.signal === 'string' && /^SIG[A-Z0-9]+$/.test(exit.signal)) ||
          !(exit.startFailed === undefined || exit.startFailed === true)) return { status: 'unknown' };
      return { status: 'ended', request, exit: { code: exit.code, signal: exit.signal, ...(exit.startFailed ? { startFailed: true } : {}) } };
    } catch (error) {
      if (error.code === 'ENOENT') return { status: 'unknown' };
      throw error;
    }
  }
  function finish(request, exit) {
    if (!UUID.test(request || '')) return false;
    if (exit !== undefined && (!exit || typeof exit !== 'object' || !(exit.code === null || Number.isInteger(exit.code) && exit.code >= 0 && exit.code <= 255) || !(exit.signal === null || typeof exit.signal === 'string' && /^SIG[A-Z0-9]+$/.test(exit.signal)) || !(exit.startFailed === undefined || exit.startFailed === true))) throw retained('Invalid C/C++ task completion.');
    const dir = directory(), active = join(dir, 'active');
    try { privateDirectory(active); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    try { fs.lstatSync(join(active, '.recovery')); return false; } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const lock = join(active, '.finish');
    try { fs.mkdirSync(lock, { mode: 0o700 }); } catch (error) { if (error.code === 'ENOENT' || error.code === 'EEXIST') return false; throw error; }
    let retired = false, ownerCreated = false;
    try {
      const ownerFd = fs.openSync(join(lock, 'owner.json'), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      ownerCreated = true;
      try { fs.writeFileSync(ownerFd, JSON.stringify({ pid: process.pid, request })); fs.fsyncSync(ownerFd); } finally { fs.closeSync(ownerFd); }
      syncDirectory(lock);
      const value = readPrivate(join(active, 'intent.json'));
      if (!matches(value, request)) return false;
      let history;
      try { history = readPrivate(join(dir, 'history', request + '.json')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; archive('history', request + '.json', { ...value, outcome: 'ended', ...(exit ? { exit } : {}) }); }
      if (history && (!matches(history, request) || history.outcome !== 'ended')) throw retained('Archived C/C++ task completion differs.');
      const retiredRoot = join(dir, 'retired');
      try { fs.mkdirSync(retiredRoot, { mode: 0o700 }); syncDirectory(dir); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      privateDirectory(retiredRoot);
      const destination = join(retiredRoot, request);
      try { fs.lstatSync(destination); throw retained('C/C++ task retirement already exists.'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      fs.renameSync(active, destination); retired = true; syncDirectory(dir); syncDirectory(retiredRoot);
    } finally {
      if (!retired) { if (ownerCreated) fs.unlinkSync(join(lock, 'owner.json')); fs.rmdirSync(lock); }
    }
    return true;
  }
  return { assertClear, prepare, assertPrepared, claimSupervisor, recordSupervisedTarget, publishTerminal, terminalAcknowledged, initializeTerminalInputJournal, terminalInputRecord, assertTerminalInputSettled, terminalInputNeedsReview, listTerminals, terminalLocation, inspectSupervisedCompletion, finish, recordFailure, recordBackendFailure };
}
module.exports = { createCppTaskIntent };
