const fs = require('node:fs/promises');
const { resolve, dirname, join, relative, isAbsolute } = require('node:path');
const { fileURLToPath } = require('node:url');
const { createHash, randomUUID } = require('node:crypto');
const { TextDecoder } = require('node:util');
const MAX_DRAFT = 2 * 1024 * 1024, MAX_ARCHIVE = 16 * 1024 * 1024, MAX_ENTRIES = 64;
// Instances in this backend process that address the same original profile
// must share the entire read-modify-write sequence, not just their own queue.
const profileOperations = new Map();
const profileFailures = new Map();
const hash = value => createHash('sha256').update(value).digest('hex');
const fault = (code, message) => Object.assign(Error(message), { code });
async function directoryIdentity(path) {
  try {
    const stat = await fs.lstat(path, { bigint: true });
    if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(path) !== path) throw fault('RECOVERY_SCOPE', 'Draft recovery directory changed.');
    return { dev: stat.dev, ino: stat.ino };
  } catch (error) {
    if (error?.code === 'RECOVERY_SCOPE') throw error;
    throw Object.assign(Error('Draft recovery directory is unavailable.', { cause: error }), { code: 'RECOVERY_SCOPE' });
  }
}

// Profile-local data only. The registered driver supplies these two nonsecret
// roots; this service creates no identity, admission, subprocess or connection.
class DraftRecoveryStore {
  constructor({ workspace = process.env.YNX_WORKSPACE_MODE === 'local' ? process.env.YNX_LOCAL_WORKSPACE : process.env.YNX_CORE_WORKSPACE, profile = process.env.THEIA_CONFIG_DIR, localProjectId = process.env.YNX_WORKSPACE_MODE === 'local' ? process.env.YNX_LOCAL_PROJECT_ID : undefined, processLease } = {}) {
    this.inputs = { workspace, profile, localProjectId }; this.processLease = processLease;
  }
  async scope() {
    if (!this.scopePromise) {
      const pending = (async () => {
      const { workspace, profile, localProjectId } = this.inputs;
      for (const path of [workspace, profile]) if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path || await fs.realpath(path) !== path) throw fault('RECOVERY_UNBOUND', 'Draft recovery profile is unavailable.');
      if (workspace === profile) throw fault('RECOVERY_UNBOUND', 'Draft recovery profile must belong to this project.');
      if (localProjectId !== undefined) {
        if (!/^[a-f0-9-]{36}$/.test(localProjectId)) throw fault('RECOVERY_UNBOUND', 'Local project binding is invalid.');
        const bindingFile = join(profile, 'ynx-local-project.json');
        const binding = await this.readProjectBinding(bindingFile, 'RECOVERY_UNBOUND');
        if (binding.schemaVersion !== 1 || binding.projectId !== localProjectId || binding.workspace !== workspace || binding.profile !== profile) throw fault('RECOVERY_UNBOUND', 'Draft recovery profile belongs to a different local project.');
      } else if (dirname(workspace) !== dirname(profile)) throw fault('RECOVERY_UNBOUND', 'Draft recovery profile must belong to this project.');
      const directory = join(profile, 'ynx-draft-recovery-v1');
      await fs.mkdir(directory, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
      if (!(await fs.lstat(directory)).isDirectory() || await fs.realpath(directory) !== directory) throw fault('RECOVERY_SCOPE', 'Draft recovery directory changed.');
      const identities = await Promise.all([workspace, profile, directory].map(directoryIdentity));
      return { workspace, profile, directory, workspaceHash: hash(workspace), identities };
      })();
      this.scopePromise = pending;
      // A failed read-only initialization is not a committed draft mutation.
      // Recheck the same binding on the next call if the original path returns.
      pending.catch(() => { if (this.scopePromise === pending) this.scopePromise = undefined; });
    }
    const scope = await this.scopePromise;
    const identities = await Promise.all([scope.workspace, scope.profile, scope.directory].map(directoryIdentity));
    if (identities.some((identity, index) => identity.dev !== scope.identities[index].dev || identity.ino !== scope.identities[index].ino)) throw fault('RECOVERY_SCOPE', 'Draft recovery directory changed.');
    if (this.inputs.localProjectId !== undefined) {
      const file = join(scope.profile, 'ynx-local-project.json');
      const binding = await this.readProjectBinding(file, 'RECOVERY_SCOPE');
      if (binding.schemaVersion !== 1 || binding.projectId !== this.inputs.localProjectId || binding.workspace !== scope.workspace || binding.profile !== scope.profile) throw fault('RECOVERY_SCOPE', 'Local project binding changed.');
    }
    return scope;
  }
  async readProjectBinding(file, code) {
    try {
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16384 || await fs.realpath(file) !== file) throw Error('Invalid project binding file.');
      const value = JSON.parse(await this.readArchive(file, stat));
      const after = await fs.lstat(file);
      if (!after.isFile() || after.isSymbolicLink() || ['dev','ino','uid','gid','mode','nlink','size','mtimeMs','ctimeMs'].some(key => after[key] !== stat[key]) || await fs.realpath(file) !== file) throw Error('Original project binding changed during reading.');
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid project binding data.');
      return value;
    } catch (error) { throw Object.assign(fault(code, 'Local project binding is unavailable or changed. Existing backups were kept.'), { cause: error }); }
  }
  async path(uri, checkTarget = false, observation) {
    if (typeof uri !== 'string' || uri.length > 8192) throw fault('RECOVERY_SCOPE', 'Invalid draft location.');
    const scope = await this.scope(), url = new URL(uri);
    if (url.protocol === 'untitled:' && !url.search && !url.hash) return undefined;
    if (url.protocol !== 'file:' || url.search || url.hash) throw fault('RECOVERY_SCOPE', 'Only this project’s editable files can be backed up.');
    const path = fileURLToPath(url), child = relative(scope.workspace, path);
    const ownProfileFile = ['settings.json', 'keybindings.json'].some(name => path === join(scope.profile, name));
    if (!ownProfileFile && (!child || child === '..' || child.startsWith('../') || child.startsWith('..\\') || isAbsolute(child))) throw fault('RECOVERY_SCOPE', 'Draft is outside this project.');
    if (checkTarget) {
      let target;
      try { target = await fs.realpath(path); if(observation)observation.exists=true; }
      catch (error) { if (error.code !== 'ENOENT') throw error; if(observation)observation.exists=false; target = join(await fs.realpath(dirname(path)), path.slice(dirname(path).length + 1)); }
      const actual = relative(scope.workspace, target);
      if (!['settings.json', 'keybindings.json'].some(name => target === join(scope.profile, name)) && (!actual || actual === '..' || actual.startsWith('../') || actual.startsWith('..\\') || isAbsolute(actual))) throw fault('RECOVERY_SCOPE', 'Draft target is outside this project.');
    }
    return path;
  }
  async validate(entry) {
    if (!entry || typeof entry.text !== 'string' || Buffer.byteLength(entry.text) > MAX_DRAFT || entry.baseHash !== null && !/^[a-f0-9]{64}$/.test(entry.baseHash || '')) throw fault('RECOVERY_LIMIT', 'This draft exceeds the automatic backup limit. Save it before closing.');
    await this.path(entry.uri);
  }
  async readArchive(path, expected) {
    const before=await fs.lstat(path);if(!before.isFile() || before.isSymbolicLink() || !Number.isSafeInteger(before.size) || before.size<0 || before.size>MAX_ARCHIVE)throw fault('RECOVERY_DAMAGED','Draft archive changed or exceeds its limit.');
    if(expected && ['dev','ino','uid','gid','mode','nlink','size','mtimeMs','ctimeMs'].some(key=>before[key]!==expected[key]))throw fault('RECOVERY_SCOPE','Draft workspace identity changed. Existing backups were kept.');
    const flags=require('node:fs').constants;let handle;
    try{handle=await fs.open(path,flags.O_RDONLY|flags.O_NOFOLLOW|flags.O_NONBLOCK);}catch(error){if(['ENOENT','ELOOP'].includes(error.code))throw fault('RECOVERY_DAMAGED','Draft archive changed during reading.');throw error;}
    try{const same=stat=>stat.isFile()&&stat.size<=MAX_ARCHIVE&&['dev','ino','uid','gid','mode','nlink','size','mtimeMs','ctimeMs'].every(key=>stat[key]===before[key]);
      if(!same(await handle.stat()))throw fault('RECOVERY_DAMAGED','Draft archive changed during reading.');
      // A growing file must not turn recovery into an unbounded read.
      const buffer=Buffer.alloc(before.size+1);let used=0;
      while(used<buffer.length){const {bytesRead}=await handle.read(buffer,used,buffer.length-used,null);if(!bytesRead)break;used+=bytesRead;}
      if(used!==before.size || !same(await handle.stat()))throw fault('RECOVERY_DAMAGED','Draft archive changed during reading.');
      let current;try{current=await fs.lstat(path);}catch(error){if(error.code==='ENOENT')throw Object.assign(fault('RECOVERY_SCOPE','Draft archive changed during reading. Existing backups were kept.'),{cause:error});throw error;}
      if(!same(current) || current.isSymbolicLink())throw fault('RECOVERY_SCOPE','Draft archive changed during reading. Existing backups were kept.');
      try { return new TextDecoder('utf-8', { fatal:true, ignoreBOM:true }).decode(buffer.subarray(0,used)); }
      catch (error) { throw Object.assign(fault('RECOVERY_DAMAGED', 'Draft archive encoding is damaged. Existing backups were kept.'), { cause:error }); }
    }finally{await handle.close();}
  }
  async workspaceBinding(scope) {
    const file = join(scope.directory, 'workspace-identity.json');
    let stat;
    try { stat = await fs.lstat(file); } catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 0o077) || stat.size > 1024 || typeof process.getuid === 'function' && stat.uid !== process.getuid()) throw fault('RECOVERY_SCOPE', 'Draft workspace identity is unavailable. Existing backups were kept.');
    let binding;
    try { binding = JSON.parse(await this.readArchive(file, stat)); } catch (error) { throw Object.assign(fault('RECOVERY_SCOPE', 'Draft workspace identity is unavailable. Existing backups were kept.'), { cause: error }); }
    const identity = scope.identities[0];
    if (binding?.schema !== 1 || typeof binding.device !== 'string' || typeof binding.inode !== 'string' || !/^[0-9]+$/.test(binding.device) || !/^[0-9]+$/.test(binding.inode) || binding.device !== String(identity.dev) || binding.inode !== String(identity.ino))
      throw fault('RECOVERY_SCOPE', 'Draft workspace identity changed. Existing backups were kept.');
    return { ...binding, markerIdentity: Object.fromEntries(['dev','ino','uid','gid','mode','nlink','size','mtimeMs','ctimeMs'].map(key => [key, stat[key]])) };
  }
  async load() {
    const scope = await this.scope(), valid = [], damaged = [];
    const binding = await this.workspaceBinding(scope);
    const names = await fs.readdir(scope.directory), pending = names.filter(name => /^\.pending-[a-f0-9-]+$/.test(name));
    if (pending.length > 8) throw fault('RECOVERY_DAMAGED', 'Interrupted draft backups were kept for review.');
    for (const name of ['a.json', 'b.json', ...pending]) {
      const path = join(scope.directory, name);
      try {
        const envelope = JSON.parse(await this.readArchive(path)), data = envelope.data;
        if (!data || data.schema !== 1 || data.workspaceHash !== scope.workspaceHash || !Number.isSafeInteger(data.generation) || data.generation < 1 || !Array.isArray(data.entries) || data.entries.length > MAX_ENTRIES || envelope.sha256 !== hash(JSON.stringify(data))) throw Error('Invalid archive');
        if (data.workspaceIdentityRequired === true && !binding) throw fault('RECOVERY_SCOPE', 'Draft workspace identity is unavailable. Existing backups were kept.');
        if (data.workspaceIdentityRequired !== undefined && data.workspaceIdentityRequired !== true) throw Error('Invalid workspace identity requirement');
        if (data.workspaceIdentity !== undefined && (data.workspaceIdentityRequired !== true || !binding || data.workspaceIdentity?.device !== binding.device || data.workspaceIdentity?.inode !== binding.inode))
          throw fault('RECOVERY_SCOPE', 'Draft workspace identity changed. Existing backups were kept.');
        const identities = new Set();
        for (const entry of data.entries) { await this.validate(entry); if (identities.has(entry.uri)) throw Error('Duplicate draft'); identities.add(entry.uri); }
        valid.push(data);
      } catch (error) {
        if (error?.code === 'RECOVERY_SCOPE') throw error;
        // I/O and permission failures do not prove that this archive is bad;
        // returning an older snapshot would conceal a potentially newer one.
        // A missing archive retains the existing read-only recovery behavior.
        if (typeof error?.code === 'string' && /^E[A-Z0-9]+$/.test(error.code) && error.code !== 'ENOENT') throw error;
        if (error.code !== 'ENOENT' || names.includes(name)) damaged.push(path);
      }
    }
    valid.sort((a, b) => b.generation - a.generation);
    if (valid.some((entry, index) => index > 0 && entry.generation === valid[index - 1].generation && JSON.stringify(entry) !== JSON.stringify(valid[index - 1]))) damaged.push('conflicting-snapshots');
    // A durable binding can precede the first snapshot after interruption, or
    // outlive missing snapshots. Neither case proves an empty draft history.
    if (!valid.length && (damaged.length || binding)) throw fault('RECOVERY_DAMAGED', 'Draft backups need review. Existing backups have been kept.');
    return { generation: valid[0]?.generation || 0, entries: valid[0]?.entries || [], damaged: [...new Set([...damaged, ...pending.map(name => join(scope.directory, name))])], binding };
  }
  async list() {
    try { const state = await this.operation(() => this.load(), true); return { status: state.damaged.length ? 'read-only' : 'ready', entries: state.entries, generation: state.generation, warning: state.damaged.length ? 'An older draft snapshot was recovered; damaged backups were kept for review.' : undefined }; }
    catch (error) { return { status: 'unavailable', entries: [], warning: typeof error?.message === 'string' && error.message ? error.message : 'Draft recovery is unavailable. Existing backups have been kept.' }; }
  }
  async getBaseline(uri, loadedText) {
    if (typeof loadedText !== 'string' || Buffer.byteLength(loadedText) > MAX_DRAFT) throw fault('RECOVERY_LIMIT', 'This file exceeds the automatic draft backup limit.');
    const observation={},path = await this.path(uri, true, observation);
    if (!path) return { hash: null, exists: false };
    let before;try{before=await fs.stat(path);}catch(error){if(error.code==='ENOENT'){
      if(observation.exists===false){const finalObservation={};if(await this.path(uri,true,finalObservation)===path && finalObservation.exists===false)return {hash:null,exists:false};}
      throw fault('RECOVERY_SCOPE','The original draft baseline changed during reading.');
    }throw error;}
    if(observation.exists!==true)throw fault('RECOVERY_SCOPE','The original draft baseline changed during reading.');
    if(!before.isFile())throw fault('RECOVERY_SCOPE','The original draft baseline is not a regular file.');
    if(!Number.isSafeInteger(before.size) || before.size<0 || before.size>MAX_DRAFT)throw fault('RECOVERY_LIMIT','This file exceeds the automatic draft backup limit.');
    const flags=require('node:fs').constants;let handle;
    try{handle=await fs.open(path,flags.O_RDONLY|flags.O_NONBLOCK);}catch(error){if(error.code==='ENOENT')throw fault('RECOVERY_SCOPE','The original draft baseline changed during reading.');throw error;}
    try {
      const same=stat=>stat.isFile()&&['dev','ino','mode','size','mtimeMs','ctimeMs'].every(key=>stat[key]===before[key]);
      if(!same(await handle.stat()))throw fault('RECOVERY_SCOPE','The original draft baseline changed during reading.');
      const buffer=Buffer.alloc(before.size+1);let used=0;
      while(used<buffer.length){const {bytesRead}=await handle.read(buffer,used,buffer.length-used,null);if(!bytesRead)break;used+=bytesRead;}
      if(used!==before.size)throw fault('RECOVERY_SCOPE','The original draft baseline changed during reading.');
      if(!same(await handle.stat()))throw fault('RECOVERY_SCOPE','The original draft baseline changed during reading.');
      let current;try{current=await fs.stat(path);}catch(error){throw Object.assign(fault('RECOVERY_SCOPE','The original draft baseline changed during reading.'),{cause:error});}
      if(!same(current))throw fault('RECOVERY_SCOPE','The original draft baseline changed during reading.');
      const finalObservation={};if(await this.path(uri,true,finalObservation)!==path || finalObservation.exists!==true)throw fault('RECOVERY_SCOPE','The original draft baseline changed during reading.');
      try{current=await fs.stat(path);}catch(error){throw Object.assign(fault('RECOVERY_SCOPE','The original draft baseline changed during reading.'),{cause:error});}
      if(!same(current))throw fault('RECOVERY_SCOPE','The original draft baseline changed during reading.');
      const raw=buffer.subarray(0,used);
      const normalized = text => text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
      return { hash: typeof loadedText === 'string' && normalized(raw.toString('utf8')) === normalized(loadedText) ? hash(raw) : null, exists: true };
    } finally { await handle.close(); }
  }
  async persist(entries, state) {
    if (state.damaged.length) throw fault('RECOVERY_DAMAGED', 'Damaged backups were kept. Save changes manually before closing.');
    const scope = await this.scope(), generation = state.generation + 1;
    const createBinding = !state.binding && state.generation === 0;
    let binding = state.binding;
    const identity = scope.identities[0];
    const data = { schema: 1, workspaceHash: scope.workspaceHash, generation, entries, ...(state.binding || createBinding ? { workspaceIdentityRequired: true, workspaceIdentity: { device: String(identity.dev), inode: String(identity.ino) } } : {}) };
    const serialized = JSON.stringify({ data, sha256: hash(JSON.stringify(data)) });
    if (Buffer.byteLength(serialized) > MAX_ARCHIVE || entries.length > MAX_ENTRIES) throw fault('RECOVERY_LIMIT', 'Automatic draft backup is full. Save changes before closing.');
    if (createBinding) {
      const marker = join(scope.directory, 'workspace-identity.json');
      const handle = await fs.open(marker, 'wx', 0o600);
      try { await handle.writeFile(JSON.stringify({ schema: 1, device: String(identity.dev), inode: String(identity.ino) })); await handle.sync(); } finally { await handle.close(); }
      const directory = await fs.open(scope.directory, 'r');
      try { await directory.sync(); } catch (error) { if (!['EINVAL', 'ENOTSUP', 'EISDIR', 'EPERM'].includes(error.code)) throw error; } finally { await directory.close(); }
      binding = await this.workspaceBinding(scope);
      if (!binding) throw fault('RECOVERY_SCOPE', 'Draft workspace identity is unavailable. Existing backups were kept.');
    }
    const target = join(scope.directory, generation % 2 ? 'a.json' : 'b.json'), temporary = join(scope.directory, `.pending-${randomUUID()}`);
    const handle = await fs.open(temporary, 'wx', 0o600);
    try { await handle.writeFile(serialized); await handle.sync(); } finally { await handle.close(); }
    // Preserve the completed pending snapshot if the project or its binding
    // changed while writing; do not replace either committed archive.
    const observed = await this.workspaceBinding(await this.scope());
    if (!!binding !== !!observed || binding && (binding.device !== observed.device || binding.inode !== observed.inode || Object.keys(binding.markerIdentity).some(key => binding.markerIdentity[key] !== observed.markerIdentity[key])))
      throw fault('RECOVERY_SCOPE', 'Draft workspace identity changed. Existing backups were kept.');
    await fs.rename(temporary, target);
    const directory = await fs.open(scope.directory, 'r');
    try { await directory.sync(); } catch (error) { if (!['EINVAL', 'ENOTSUP', 'EISDIR', 'EPERM'].includes(error.code)) throw error; } finally { await directory.close(); }
    return { status: 'saved', generation };
  }
  operation(task, readOnly = false) {
    const key = this.inputs.profile, previous = profileOperations.get(key) || Promise.resolve();
    const result = previous.then(async () => {
      if (!readOnly && profileFailures.has(key)) throw profileFailures.get(key);
      if (!this.processLease) return task();
      let completed = false;
      try { return await this.processLease((await this.scope()).directory, async () => { const value = await task(); completed = true; return value; }); }
      catch (error) { if (!readOnly && completed && !profileFailures.has(key)) profileFailures.set(key, error); throw error; }
    }), tail = result.catch(() => {});
    profileOperations.set(key, tail);
    tail.then(() => { if (profileOperations.get(key) === tail) profileOperations.delete(key); });
    return result;
  }
  async persistOriginal(entries, state) {
    // This condition is known before touching the archive and is not an
    // uncertain write; a later explicit repair may make the profile usable.
    if (state.damaged.length) throw fault('RECOVERY_DAMAGED', 'Damaged backups were kept. Save changes manually before closing.');
    try { return await this.persist(entries, state); }
    catch (error) {
      // Both local and brokered stores reject this limit before writing.
      if (error?.code !== 'RECOVERY_LIMIT' && !profileFailures.has(this.inputs.profile)) profileFailures.set(this.inputs.profile, error);
      throw error;
    }
  }
  upsert(entry) {
    return this.operation(async () => {
      await this.validate(entry); await this.path(entry.uri, true);
      const state = await this.load(), previous = state.entries.find(item => item.uri === entry.uri);
      if (previous && previous.baseHash !== entry.baseHash) throw fault('RECOVERY_STALE', 'Another recovered draft must be reviewed before replacing it.');
      return this.persistOriginal([...state.entries.filter(item => item.uri !== entry.uri), { uri: entry.uri, text: entry.text, baseHash: entry.baseHash }], state);
    });
  }
  upsertSnapshot(entry, expected, projectId) {
    if(!this.supportsAtomicRelocation())return Promise.reject(fault('RECOVERY_UNAVAILABLE','Exclusive draft updates are unavailable on this host. Existing backups were kept.'));
    return this.operation(async () => {
      if (projectId !== undefined && (typeof projectId !== 'string' || projectId !== this.inputs.localProjectId)) throw fault('RECOVERY_SCOPE', 'The original local project changed. Existing backups were kept.');
      await this.validate(entry);await this.path(entry.uri,true);
      const state=await this.load(),current=state.entries.find(item=>item.uri===entry.uri);
      if(expected===null ? !!current : !expected || !Number.isSafeInteger(expected.generation) || expected.generation!==state.generation || !current || expected.entry?.uri!==entry.uri || expected.entry.text!==current.text || expected.entry.baseHash!==current.baseHash)
        throw fault('RECOVERY_STALE','The original draft changed. Existing backups were kept.');
      if(current && current.baseHash!==entry.baseHash)throw fault('RECOVERY_STALE','Another recovered draft must be reviewed before replacing it.');
      return this.persistOriginal([...state.entries.filter(item=>item.uri!==entry.uri),{uri:entry.uri,text:entry.text,baseHash:entry.baseHash}],state);
    });
  }
  supportsAtomicRelocation() { return typeof this.processLease === 'function'; }
  relocate(source, expected, copy, generation) {
    if(!this.supportsAtomicRelocation())return Promise.reject(fault('RECOVERY_UNAVAILABLE','Atomic draft relocation is unavailable on this host. Original backups were kept.'));
    return this.operation(async () => {
      if(!Number.isSafeInteger(generation) || generation<1)throw fault('RECOVERY_STALE','The original draft generation is unavailable. Existing backups were kept.');
      await this.validate(expected);await this.validate(copy);await this.path(source);await this.path(copy.uri,true);
      if(source!==expected.uri || new URL(source).protocol!=='file:' || new URL(copy.uri).protocol!=='untitled:' || copy.baseHash!==null || copy.text!==expected.text || source===copy.uri)throw fault('RECOVERY_SCOPE','Invalid original draft relocation.');
      const state=await this.load(),original=state.entries.find(entry=>entry.uri===source);
      if(state.generation!==generation || !original || original.text!==expected.text || original.baseHash!==expected.baseHash || state.entries.some(entry=>entry.uri===copy.uri))throw fault('RECOVERY_STALE','The original draft or recovered copy changed. Existing backups were kept.');
      return this.persistOriginal([...state.entries.filter(entry=>entry.uri!==source),{uri:copy.uri,text:copy.text,baseHash:null}],state);
    });
  }
  remove(uri, expected) {
    return this.operation(async () => {
      await this.path(uri); const state = await this.load();
      if (state.damaged.length) throw fault('RECOVERY_DAMAGED', 'Damaged backups were kept. Save changes manually before closing.');
      const current=state.entries.find(item => item.uri === uri);
      if (!current && expected === null) return { status: 'unchanged' };
      if (!expected || !Number.isSafeInteger(expected.generation) || expected.generation !== state.generation || !current || expected.entry?.uri !== uri || expected.entry.text !== current.text || expected.entry.baseHash !== current.baseHash)
        throw fault('RECOVERY_STALE', 'The original draft changed. Existing backups were kept.');
      if (!this.supportsAtomicRelocation()) throw fault('RECOVERY_UNAVAILABLE', 'Exclusive draft removal is unavailable on this host. Existing backups were kept.');
      return this.persistOriginal(state.entries.filter(item => item.uri !== uri), state);
    });
  }
}
module.exports = { DraftRecoveryStore, MAX_DRAFT, MAX_ARCHIVE, MAX_ENTRIES };
