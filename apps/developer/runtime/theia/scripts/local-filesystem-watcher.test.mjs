import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, Module } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdtemp, mkdir, writeFile, readFile, realpath, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { localWorkbenchSandboxPolicy, localWorkbenchPathIdentities } from '../../../desktop/local-workbench.mjs';
const require = createRequire(import.meta.url);
// Rendering is headless. DI, FileService, FileTree resolution and native events are retained.
class Element {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.attrs = {}; this.dataset = {}; this.style = {}; this.events = {}; this._text = ''; this._value = ''; this.classList = { add() {}, remove() {}, contains: () => false, toggle() {} }; }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map(x => x.textContent).join(''); }
  set value(value) { this._value = value; }
  get value() { return this._value; }
  append(...nodes) { for (const node of nodes) { this.children.push(node); node.parentElement = this; if (this.tagName === 'SELECT' && this.children.length === 1) this.value = node.value; } }
  appendChild(node) { this.append(node); return node; }
  replaceChildren(...nodes) { this.children = []; this._text = ''; this.append(...nodes); }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  getAttribute(key) { return this.attrs[key]; }
  removeAttribute(key) { delete this.attrs[key]; }
  addEventListener(key, callback) { (this.events[key] ||= []).push(callback); }
  removeEventListener(key, callback) { this.events[key] = (this.events[key] || []).filter(x => x !== callback); }
  fire(key, event = {}) { for (const callback of this.events[key] || []) callback(event); }
  matches(selector) { if (selector === 'option[value=Workspace]') return this.tagName === 'OPTION' && this.value === 'Workspace'; if (selector === '[role="alert"]') return this.attrs.role === 'alert'; return this.tagName.toLowerCase() === selector; }
  querySelector(selector) { return this.children.find(child => child.matches(selector)) || this.children.map(child => child.querySelector(selector)).find(Boolean); }
  querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
  getContext() { return {createLinearGradient:()=>({addColorStop(){}}), fillRect(){}, measureText:t=>({width:String(t).length*8}),getImageData:()=>({data:new Uint8ClampedArray([0,0,0,255])})}; }
  focus() {} select() {} showModal() { this.open = true; } close() { this.open = false; }
  remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(x => x !== this); }
  contains(node) { return this === node || this.children.some(child => child.contains(node)); }
}
const document = { queryCommandSupported:()=>false, createElement: tag => { const node = new Element(tag); node.ownerDocument = document; return node; }, addEventListener() {}, removeEventListener() {} };
document.body = document.createElement('body'); document.documentElement = document.createElement('html');
globalThis.Element = Element; globalThis.HTMLElement = Element; globalThis.document = document;
globalThis.DragEvent = class {};
globalThis.window = { document, localStorage: { getItem: () => null }, addEventListener() {}, removeEventListener() {}, getComputedStyle: () => ({}) };
Object.defineProperty(globalThis, 'navigator', { value: { platform: 'MacIntel', userAgent: 'retained-node-test' }, configurable: true });
window.navigator = globalThis.navigator; globalThis.self=window;
require('reflect-metadata');
process.env.NODE_PATH = fileURLToPath(new URL('../node_modules', import.meta.url)); Module._initPaths();
Module._extensions['.css'] = module => {module.exports={};};
require('@theia/core/lib/browser/frontend-application-config-provider').FrontendApplicationConfigProvider.set({applicationName:'YNX Test'});

const { Container } = require('@theia/core/shared/inversify');
const { ILogger } = require('@theia/core/lib/common');
const { bindFileSystemWatcherServer } = require('@theia/filesystem/lib/node/filesystem-backend-module');
const { FileSystemWatcherService, FileSystemWatcherServer } = require('@theia/filesystem/lib/common/filesystem-watcher-protocol');
const { ParcelWatcherOptions } = require('@theia/filesystem/lib/node/parcel-watcher/parcel-options');
const { DiskFileSystemProvider } = require('@theia/filesystem/lib/node/disk-file-system-provider');
const { FileService } = require('@theia/filesystem/lib/browser/file-service');
const { FileTree, DirNode } = require('@theia/filesystem/lib/browser/file-tree/file-tree');
const { FileTreeModel } = require('@theia/filesystem/lib/browser/file-tree/file-tree-model');
const URI = require('@theia/core/lib/common/uri').default;
const { bindLocalFilesystemWatcher } = require('../../ynx-workbench/lib/local-filesystem-watcher');
const logger = { warn() {}, debug() {}, info() {}, error(error) { console.error(error); }, child() { return this; } };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const uri = path => new URI(pathToFileURL(path).href);
const timeout = async predicate => { for (let i = 0; i < 100; i++) { if (await predicate()) return; await sleep(30); } assert.fail('Expected real watcher/tree event within 3 seconds'); };

test('watcher binding leaves hosted mode and other OS backends untouched', () => {
  for (const [mode, platform] of [['hosted', 'darwin'], ['local', 'linux'], ['local', 'win32']]) {
    bindLocalFilesystemWatcher(() => assert.fail('Unexpected rebind'), { YNX_WORKSPACE_MODE: mode }, platform);
  }
});

test('actual local watcher service waits for the original native subscription', async () => {
  const { ParcelFileSystemWatcherService } = require('@theia/filesystem/lib/node/parcel-watcher/parcel-filesystem-service');
  const { requireNativeWatcherReadiness } = require('../../ynx-workbench/lib/local-filesystem-watcher');
  const service = new ParcelFileSystemWatcherService(); let finish;
  const started = new Promise(resolve => { finish = resolve; });
  service.createWatcher = () => ({ whenStarted: started, whenDisposed: new Promise(() => {}), removeRef() {} });
  requireNativeWatcherReadiness(service); let settled = false;
  const pending = service.watchFileChanges(1, 'file:///isolated-existing-source.py', { ignored: [] }).then(id => { settled = true; return id; });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(settled, false);
  finish(true); assert.equal(await pending, 0); assert.equal(service.watcherHandles.has(0), true);
});

test('actual local watcher service does not acknowledge a retired subscription', async () => {
  const { ParcelFileSystemWatcherService } = require('@theia/filesystem/lib/node/parcel-watcher/parcel-filesystem-service');
  const { requireNativeWatcherReadiness } = require('../../ynx-workbench/lib/local-filesystem-watcher');
  const service = new ParcelFileSystemWatcherService(); let removed = 0;
  service.createWatcher = () => ({ whenStarted: Promise.resolve(false), whenDisposed: new Promise(() => {}), removeRef() { removed++; } });
  requireNativeWatcherReadiness(service);
  await assert.rejects(service.watchFileChanges(1, 'file:///isolated-existing-source.py', { ignored: [] }), /native file watcher did not start/i);
  assert.equal(removed, 1); assert.equal(service.watcherHandles.size, 0);
});

test('actual local watcher service preserves startup failure and removes its original handle', async () => {
  const { ParcelFileSystemWatcherService } = require('@theia/filesystem/lib/node/parcel-watcher/parcel-filesystem-service');
  const { requireNativeWatcherReadiness } = require('../../ynx-workbench/lib/local-filesystem-watcher');
  const service = new ParcelFileSystemWatcherService(), failure = Error('controlled native startup failure'); let removed = 0;
  service.createWatcher = () => ({ whenStarted: Promise.reject(failure), whenDisposed: new Promise(() => {}), removeRef() { removed++; } });
  requireNativeWatcherReadiness(service);
  await assert.rejects(service.watchFileChanges(1, 'file:///isolated-existing-source.py', { ignored: [] }), error => error === failure);
  assert.equal(removed, 1); assert.equal(service.watcherHandles.size, 0);
});

test('actual FileService reports local watch setup failure before debug prelaunch', { timeout: 10000 }, async t => {
  const { installFileWatchGuard, installDebugTaskGuard, bindDebugFileChanges } = require('../../ynx-workbench/lib/native-save-confirmation');
  const { FileSystemWatcherErrorHandler } = require('@theia/filesystem/lib/browser/filesystem-watcher-error-handler');
  const expected = Error('controlled watch setup failure'); let report;
  const logged = new Promise(resolve => { report = resolve; });
  const files = new FileService(); files.preferences = { get: (_key, fallback) => fallback }; files.logger = { error: report };
  const handler = new FileSystemWatcherErrorHandler(); handler.messageService = { warn: async () => undefined };
  files.watcherErrorHandler = handler;
  const disk = new DiskFileSystemProvider(); disk.watch = () => { throw expected; };
  const registration = files.registerProvider('file', disk);
  t.after(() => { registration.dispose(); disk.dispose(); });
  installFileWatchGuard(FileService.prototype);
  const resource = new URI('file:///isolated-existing-source.py');
  const watch = files.watch(resource); t.after(() => watch.dispose()); let timer;
  try { assert.equal(await Promise.race([logged, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('No watcher failure logged')), 3000); })]), expected); }
  finally { clearTimeout(timer); }
  assert.equal(handler.watchHandlesExhausted, true);
  class Manager { async runTask() { assert.fail('Unwatched source must not launch its prelaunch task'); } }
  installDebugTaskGuard(Manager.prototype, () => false, () => undefined);
  const manager = new Manager(); manager.shell = { widgets: [{ editor: { uri: resource } }], onDidAddWidget: () => ({ dispose() {} }) };
  const release = bindDebugFileChanges(manager, files);
  try { await assert.rejects(manager.runTask(undefined, 'build', true), /file watcher is unavailable or reported an error/); }
  finally { release(); }
});

test('actual FileService retains old watch exclusions after preferences change', { timeout: 10000 }, async t => {
  const { installDebugTaskGuard, bindDebugFileChanges } = require('../../ynx-workbench/lib/native-save-confirmation');
  const files = new FileService(); files.preferences = { get: (_key, fallback) => fallback }; files.logger = logger;
  files.watcherErrorHandler = { watchHandlesExhausted: false };
  const disk = new DiskFileSystemProvider(); disk.watch = () => ({ dispose() {} });
  const registration = files.registerProvider('file', disk); t.after(() => { registration.dispose(); disk.dispose(); });
  const resource = new URI('file:///isolated-existing-source.py');
  const oldWatch = await files.doWatch(resource, { recursive: false, excludes: ['**/*.py'] }); t.after(() => oldWatch.dispose());
  let calls = 0; class Manager { async runTask() { calls++; return true; } }
  installDebugTaskGuard(Manager.prototype, () => false, () => undefined);
  const manager = new Manager(); manager.shell = { widgets: [{ editor: { uri: resource } }], onDidAddWidget: () => ({ dispose() {} }) };
  const release = bindDebugFileChanges(manager, files); t.after(release);
  await assert.rejects(manager.runTask(undefined, 'build', true), /excluded from file monitoring/); assert.equal(calls, 0);
  oldWatch.dispose(); const replacement = await files.doWatch(resource, { recursive: false, excludes: [] }); t.after(() => replacement.dispose());
  assert.equal(await manager.runTask(undefined, 'build', true), true); assert.equal(calls, 1);
});

test('actual FileService receives remote watch RPC rejection', { timeout: 10000 }, async t => {
  const { RemoteFileSystemProvider } = require('@theia/filesystem/lib/common/remote-file-system-provider');
  const { FileSystemWatcherErrorHandler } = require('@theia/filesystem/lib/browser/filesystem-watcher-error-handler');
  require('../../ynx-workbench/lib/remote-file-watch-errors').install(RemoteFileSystemProvider.prototype);
  const files = new FileService(); files.preferences = { get: (_key, fallback) => fallback }; files.logger = logger;
  const handler = new FileSystemWatcherErrorHandler(); handler.isElectron = () => false; handler.messageService = { warn: async () => undefined }; files.watcherErrorHandler = handler;
  const provider = new RemoteFileSystemProvider(); let rejectWatch;
  provider.server = { watch: () => new Promise((_, reject) => { rejectWatch = reject; }), unwatch: async () => {} };
  const registration = files.registerProvider('file', provider); t.after(() => { registration.dispose(); provider.dispose(); });
  const watch = await files.doWatch(new URI('file:///isolated-existing-source.py'), { recursive: false, excludes: [] }); t.after(() => watch.dispose());
  rejectWatch(Error('controlled backend watch rejection')); await new Promise(resolve => setImmediate(resolve)); assert.equal(handler.watchHandlesExhausted, true);
});

test('actual disk provider reports asynchronous backend watch failure', { timeout: 10000 }, async t => {
  require('../../ynx-workbench/lib/disk-file-watch-errors').install(DiskFileSystemProvider.prototype);
  const provider = new DiskFileSystemProvider(), failure = Error('controlled native watch rejection');
  const response = Promise.reject(failure); response.catch(() => {}); let errors = 0;
  provider.watcher = { watchFileChanges: () => response, unwatchFileChanges: async () => {} };
  provider.onFileWatchError(() => { errors++; }); t.after(() => provider.dispose());
  const watch = provider.watch(new URI('file:///isolated-existing-source.py'), { recursive: false, excludes: [] }); t.after(() => watch.dispose());
  await new Promise(resolve => setImmediate(resolve)); assert.equal(errors, 1);
});

test('actual disk provider releases a watch allocated after disposal', { timeout: 10000 }, async t => {
  require('../../ynx-workbench/lib/disk-file-watch-errors').install(DiskFileSystemProvider.prototype);
  const provider = new DiskFileSystemProvider(), released = []; let resolveWatch, errors = 0;
  provider.watcher = { watchFileChanges: () => new Promise(resolve => { resolveWatch = resolve; }), unwatchFileChanges: async id => { released.push(id); } };
  provider.onFileWatchError(() => { errors++; }); t.after(() => provider.dispose());
  const watch = provider.watch(new URI('file:///isolated-existing-source.py'), { recursive: false, excludes: [] });
  watch.dispose(); resolveWatch(12); await new Promise(resolve => setImmediate(resolve)); assert.deepEqual(released, [12]); assert.equal(errors, 0);
});

test('actual provider server acknowledges only an established original native watch', { timeout: 10000 }, async t => {
  const { FileSystemProviderServer } = require('@theia/filesystem/lib/common/remote-file-system-provider');
  const adapter = require('../../ynx-workbench/lib/disk-file-watch-errors'); adapter.install(DiskFileSystemProvider.prototype); adapter.installServer(FileSystemProviderServer.prototype);
  let finish; const disk = new DiskFileSystemProvider(); disk.watcher = { watchFileChanges: () => new Promise(resolve => { finish = resolve; }), unwatchFileChanges: async () => {} };
  const server = new FileSystemProviderServer(); server.provider = disk; t.after(() => { server.dispose(); disk.dispose(); });
  let settled = false; const pending = server.watch(7, 'file:///isolated-existing-source.py', { recursive: false, excludes: [] }).then(value => { settled = true; return value; });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(settled, false);
  finish(12); assert.deepEqual(await pending, { ynxNativeWatchReady: 1 }); await server.unwatch(7);
});

test('actual provider server cannot acknowledge a watch closed before native startup', { timeout: 10000 }, async t => {
  const { FileSystemProviderServer } = require('@theia/filesystem/lib/common/remote-file-system-provider');
  const adapter = require('../../ynx-workbench/lib/disk-file-watch-errors'); adapter.install(DiskFileSystemProvider.prototype); adapter.installServer(FileSystemProviderServer.prototype);
  let finish; const released = [], disk = new DiskFileSystemProvider(); disk.watcher = { watchFileChanges: () => new Promise(resolve => { finish = resolve; }), unwatchFileChanges: async id => { released.push(id); } };
  const server = new FileSystemProviderServer(); server.provider = disk; t.after(() => { server.dispose(); disk.dispose(); });
  const pending = server.watch(8, 'file:///isolated-existing-source.py', { recursive: false, excludes: [] });
  await server.unwatch(8); finish(13); await assert.rejects(pending, /watch.*retired/i); assert.deepEqual(released, [13]);
});

test('actual provider server preserves native watch startup failure', { timeout: 10000 }, async t => {
  const { FileSystemProviderServer } = require('@theia/filesystem/lib/common/remote-file-system-provider');
  const adapter = require('../../ynx-workbench/lib/disk-file-watch-errors'); adapter.install(DiskFileSystemProvider.prototype); adapter.installServer(FileSystemProviderServer.prototype);
  let reject; const failure = Error('controlled native startup failure'), disk = new DiskFileSystemProvider();
  disk.watcher = { watchFileChanges: () => new Promise((_, fail) => { reject = fail; }), unwatchFileChanges: async () => {} };
  let errors = 0; disk.onFileWatchError(() => { errors++; });
  const server = new FileSystemProviderServer(); server.provider = disk; t.after(() => { server.dispose(); disk.dispose(); });
  const pending = server.watch(9, 'file:///isolated-existing-source.py', { recursive: false, excludes: [] });
  reject(failure); await assert.rejects(pending, error => error === failure); assert.equal(errors, 1); assert.equal(server.watchers.has(9), false);
});

test('actual remote provider receives original native watch readiness', { timeout: 10000 }, async t => {
  const { FileSystemProviderServer, RemoteFileSystemProvider } = require('@theia/filesystem/lib/common/remote-file-system-provider');
  const adapter = require('../../ynx-workbench/lib/disk-file-watch-errors'); adapter.install(DiskFileSystemProvider.prototype); adapter.installServer(FileSystemProviderServer.prototype);
  require('../../ynx-workbench/lib/remote-file-watch-errors').install(RemoteFileSystemProvider.prototype);
  let finish; const disk = new DiskFileSystemProvider(); disk.watcher = { watchFileChanges: () => new Promise(resolve => { finish = resolve; }), unwatchFileChanges: async () => {} };
  const server = new FileSystemProviderServer(); server.provider = disk; server.onDidCloseConnection = () => ({ dispose() {} }); const remote = new RemoteFileSystemProvider(); remote.server = server;
  t.after(() => { remote.dispose(); server.dispose(); disk.dispose(); });
  const watch = remote.watch(new URI('file:///isolated-existing-source.py'), { recursive: false, excludes: [] }); t.after(() => watch.dispose());
  let settled = false; const pending = watch.ynxNativeWatchReady().then(value => { settled = true; return value; });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(settled, false); finish(14); assert.equal(await pending, true);
});

test('actual disk provider forwards real native changes', { timeout: 15000, skip: process.platform !== 'darwin' }, async t => {
  const adapter = require('../../ynx-workbench/lib/disk-file-watch-errors'); adapter.install(DiskFileSystemProvider.prototype);
  const { FileSystemProviderServer, RemoteFileSystemProvider } = require('@theia/filesystem/lib/common/remote-file-system-provider'); adapter.installServer(FileSystemProviderServer.prototype);
  require('../../ynx-workbench/lib/remote-file-watch-errors').install(RemoteFileSystemProvider.prototype);
  const { ParcelFileSystemWatcherService } = require('@theia/filesystem/lib/node/parcel-watcher/parcel-filesystem-service');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ynx-watch-existing-'))), source = join(root, 'source.py'), marker = join(root, 'ready.txt');
  t.after(() => rm(root, { recursive: true, force: true })); await writeFile(source, 'before\n'); await writeFile(marker, 'before\n');
  const service = require('../../ynx-workbench/lib/local-filesystem-watcher').requireNativeWatcherReadiness(new ParcelFileSystemWatcherService({ parcelOptions: { backend: 'kqueue' } })), disk = new DiskFileSystemProvider(), changes = [];
  disk.watcher = { setClient: client => service.setClient(client), watchFileChanges: (path, options) => service.watchFileChanges(0, path, options), unwatchFileChanges: id => service.unwatchFileChanges(id), dispose() {} };
  disk.init(); const listener = disk.onDidChangeFile(batch => changes.push(...batch));
  const server = new FileSystemProviderServer(); server.provider = disk; server.onDidCloseConnection = () => ({ dispose() {} }); const remote = new RemoteFileSystemProvider(); remote.server = server;
  const watch = remote.watch(uri(root), { recursive: true, excludes: [] });
  t.after(async () => { watch.dispose(); remote.dispose(); server.dispose(); listener.dispose(); disk.dispose(); for (const watcher of service.watchers.values()) await watcher._dispose(); });
  assert.equal(await watch.ynxNativeWatchReady(), true);
  await writeFile(marker, 'ready\n'); await timeout(() => changes.some(event => event.resource.toString() === uri(marker).toString())); changes.length = 0;
  await writeFile(source, 'after\n'); await timeout(() => changes.some(event => event.resource.toString() === uri(source).toString()));
});

test('actual macOS native watch gates and observes prelaunch source changes', { timeout: 15000, skip: process.platform !== 'darwin' }, async t => {
  const { ParcelFileSystemWatcherService } = require('@theia/filesystem/lib/node/parcel-watcher/parcel-filesystem-service');
  const { FileSystemProviderServer, RemoteFileSystemProvider } = require('@theia/filesystem/lib/common/remote-file-system-provider');
  const diskAdapter = require('../../ynx-workbench/lib/disk-file-watch-errors'); diskAdapter.install(DiskFileSystemProvider.prototype); diskAdapter.installServer(FileSystemProviderServer.prototype);
  require('../../ynx-workbench/lib/remote-file-watch-errors').install(RemoteFileSystemProvider.prototype);
  const { installDebugTaskGuard, bindDebugFileChanges } = require('../../ynx-workbench/lib/native-save-confirmation');
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ynx-debug-original-watch-'))), source = join(root, 'source.py'), marker = join(root, 'ready.txt');
  t.after(() => rm(root, { recursive: true, force: true })); await writeFile(source, 'before\n'); await writeFile(marker, 'before\n');
  const service = require('../../ynx-workbench/lib/local-filesystem-watcher').requireNativeWatcherReadiness(new ParcelFileSystemWatcherService({ parcelOptions: { backend: 'kqueue' } }));
  const disk = new DiskFileSystemProvider(); disk.watcher = { setClient: client => service.setClient(client), watchFileChanges: (path, options) => service.watchFileChanges(0, path, options), unwatchFileChanges: id => service.unwatchFileChanges(id), dispose() {} }; disk.init();
  const server = new FileSystemProviderServer(); server.provider = disk; server.onDidCloseConnection = () => ({ dispose() {} }); server.init(); const remote = new RemoteFileSystemProvider(); remote.server = server;
  server.setClient({ notifyDidChangeFile: event => remote.onDidChangeFileEmitter.fire(event.changes.map(change => ({ resource: new URI(change.resource), type: change.type }))), notifyFileWatchError: () => remote.onFileWatchErrorEmitter.fire() });
  const files = new FileService(); files.preferences = { get: (_key, fallback) => fallback }; files.logger = logger; files.watcherErrorHandler = { watchHandlesExhausted: false };
  const registration = files.registerProvider('file', remote); const events = []; const listener = files.onDidFilesChange(event => events.push(...event.changes));
  t.after(async () => { listener.dispose(); registration.dispose(); remote.dispose(); server.dispose(); disk.dispose(); for (const watcher of service.watchers.values()) await watcher._dispose(); });
  let started, finish; const taskStarted = new Promise(resolve => { started = resolve; }), taskFinish = new Promise(resolve => { finish = resolve; }); t.after(() => finish());
  class Manager { async runTask() { started(); await taskFinish; return true; } }
  installDebugTaskGuard(Manager.prototype, () => false, () => undefined); const manager = new Manager(), sourceUri = uri(source);
  manager.shell = { widgets: [{ editor: { uri: sourceUri } }], onDidAddWidget: () => ({ dispose() {} }) }; manager.messageService = { warn() {} };
  const release = bindDebugFileChanges(manager, files, { getContext: async () => ({ mode: 'local', platform: 'darwin', workspace: root, workspaceUri: uri(root).toString(), projectId: 'test', instanceId: 'instance' }) }); t.after(release);
  const pending = manager.runTask(undefined, 'build', true); await taskStarted;
  await writeFile(marker, 'ready\n'); await timeout(() => events.some(event => event.resource.toString() === uri(marker).toString())); events.length = 0;
  await writeFile(source, 'after\n'); await timeout(() => events.some(event => event.resource.toString() === sourceUri.toString())); finish(); assert.equal(await pending, false);
});

test('actual backend watch failure reaches FileService through provider server', { timeout: 10000 }, async t => {
  const { FileSystemProviderServer, RemoteFileSystemProvider } = require('@theia/filesystem/lib/common/remote-file-system-provider');
  const { FileSystemWatcherErrorHandler } = require('@theia/filesystem/lib/browser/filesystem-watcher-error-handler');
  require('../../ynx-workbench/lib/disk-file-watch-errors').install(DiskFileSystemProvider.prototype);
  require('../../ynx-workbench/lib/remote-file-watch-errors').install(RemoteFileSystemProvider.prototype);
  const disk = new DiskFileSystemProvider(); let rejectWatch;
  disk.watcher = { setClient() {}, watchFileChanges: () => new Promise((_, reject) => { rejectWatch = reject; }), unwatchFileChanges: async () => {}, dispose() {} };
  disk.init(); const server = new FileSystemProviderServer(); server.provider = disk; server.init();
  const remote = new RemoteFileSystemProvider(); remote.server = server; server.setClient({ notifyFileWatchError: () => remote.onFileWatchErrorEmitter.fire() });
  const files = new FileService(); files.preferences = { get: (_key, fallback) => fallback }; files.logger = logger;
  const handler = new FileSystemWatcherErrorHandler(); handler.isElectron = () => false; handler.messageService = { warn: async () => undefined }; files.watcherErrorHandler = handler;
  const registration = files.registerProvider('file', remote); t.after(() => { registration.dispose(); remote.dispose(); server.dispose(); });
  const watch = await files.doWatch(new URI('file:///isolated-existing-source.py'), { recursive: false, excludes: [] }); t.after(() => watch.dispose());
  rejectWatch(Error('controlled native watcher failure')); await new Promise(resolve => setImmediate(resolve)); assert.equal(handler.watchHandlesExhausted, true);
});

async function exercise(root) {
  const container = new Container();
  container.bind(ILogger).toConstantValue(logger);
  bindFileSystemWatcherServer(container.bind.bind(container));
  bindLocalFilesystemWatcher(container.rebind.bind(container), { YNX_WORKSPACE_MODE: 'local' }, 'darwin');
  assert.equal(container.get(ParcelWatcherOptions).backend, 'kqueue');
  const service = container.get(FileSystemWatcherService);
  assert.equal(service.options.parcelOptions.backend, 'kqueue');
  assert.equal(container.get(FileSystemWatcherService), service);
  const disk = new DiskFileSystemProvider(); disk.watcher = container.get(FileSystemWatcherServer); disk.logger = logger; disk.init();
  const files = new FileService(); files.preferences = { get: (key, fallback) => fallback }; files.logger = logger;
  files.encodingService = new (require('@theia/core/lib/common/encoding-service').EncodingService)();
  files.encodingRegistry = new (require('@theia/core/lib/browser/encoding-registry').EncodingRegistry)();
  files.encodingRegistry.encodingService = files.encodingService; files.encodingRegistry.preferences = files.preferences;
  files.progressService = { withProgress: async (label, place, task) => task() };
  files.labelProvider = { getLongName: resource => resource.toString() };
  files.registerProvider('file', disk);
  const tree = new FileTree(); tree.fileService = files; tree.messagingService = { error: error => assert.fail(error) };
  const rootNode = DirNode.createRoot(await files.resolve(uri(root))); rootNode.expanded = true;
  // Retained FileTreeModel event classification/affected-node routing, with only
  // the Lumino model/container lifecycle replaced by this headless node map.
  const model = Object.create(FileTreeModel.prototype); model.compressionToggle = { compress: false };
  model.tree = { root: rootNode };
  const nodes = new Map([[rootNode.uri.toString(), rootNode]]); let pending = Promise.resolve();
  model.getNode = id => nodes.get(id);
  model.refresh = node => { pending = pending.then(async () => {
    node.children = await tree.resolveChildren(node);
    for (const child of node.children) nodes.set(child.uri.toString(), child);
  }); return pending; };
  const events = []; let errors = 0;
  const listener = files.onDidFilesChange(event => { events.push(...event.changes); model.onFilesChanged(event); });
  const errorListener = disk.onFileWatchError(() => errors++);
  const watch = files.watch(uri(root), { recursive: true, excludes: ['**/excluded/**'] });
  const names = () => rootNode.children.map(node => node.uri.path.base).sort();
  try {
    await timeout(() => service.watchers.size > 0);
    await Promise.all([...service.watchers.values()].map(watcher => watcher.whenStarted));
    await files.create(uri(join(root, 'hello.cpp')));
    await timeout(() => names().includes('hello.cpp'));
    await files.write(uri(join(root, 'hello.cpp')), 'int main() { return 0; }\n');
    await timeout(() => events.some(event => event.type === 0 && event.resource.path.base === 'hello.cpp'));
    assert.equal(await readFile(join(root, 'hello.cpp'), 'utf8'), 'int main() { return 0; }\n');
    await files.move(uri(join(root, 'hello.cpp')), uri(join(root, 'renamed.cpp')));
    await timeout(() => names().includes('renamed.cpp') && !names().includes('hello.cpp'));
    await writeFile(join(root, 'external.cpp'), 'external');
    await timeout(() => names().includes('external.cpp'));
    const start = events.length;
    await writeFile(join(root, 'external.cpp'), 'external changed');
    await timeout(() => events.slice(start).some(event => event.type === 0 && event.resource.path.base === 'external.cpp'));
    await rename(join(root, 'external.cpp'), join(root, 'external-renamed.cpp'));
    await timeout(() => names().includes('external-renamed.cpp') && !names().includes('external.cpp'));
    await mkdir(join(root, '.vscode'));
    await timeout(() => names().includes('.vscode'));
    const nested = nodes.get(uri(join(root, '.vscode')).toString()); nested.expanded = true;
    await writeFile(join(root, '.vscode', 'tasks.json'), '{}');
    await timeout(() => nested.children.some(node => node.uri.path.base === 'tasks.json'));
    await files.delete(uri(join(root, 'renamed.cpp')));
    await rm(join(root, 'external-renamed.cpp'));
    await timeout(() => !names().includes('renamed.cpp') && !names().includes('external-renamed.cpp'));
    await mkdir(join(root, 'excluded')); await sleep(100);
    const before = events.length;
    await writeFile(join(root, 'excluded', 'private.txt'), 'ignored'); await sleep(250);
    assert.equal(events.slice(before).some(event => event.resource.path.base === 'private.txt'), false);
    assert.equal(errors, 0);
    assert.ok(events.every(event => event.resource.path.toString() === root || event.resource.path.toString().startsWith(root + '/')));
    console.log('Verified native kqueue -> dispatcher -> Disk provider -> FileService -> retained FileTreeModel/FileTree:', root);
  } finally {
    watch.dispose(); listener.dispose(); errorListener.dispose(); disk.dispose();
    for (const watcher of service.watchers.values()) { clearTimeout(watcher.deferredDisposalTimer); await watcher._dispose(); }
    await pending;
  }
}

if (process.env.YNX_WATCHER_TEST_CHILD) {
  test('production sandbox: real mounted-volume create/save/move/delete/external/nested/excluded events refresh retained tree', () => exercise(process.env.YNX_LOCAL_WORKSPACE));
} else {
  test('local macOS watcher operates in unchanged production sandbox on mounted volume', { skip: process.platform !== 'darwin' }, async () => {
    const base = process.env.YNX_WATCHER_TEST_BASE || '/Volumes/Data/Users/huangjiahao/.ynx-ide-build-artifacts-v2-20261005';
    const scratch = await mkdtemp(join(base, 'watcher-native-regression-'));
    const workspace = join(scratch, '原生 C++ 长目录 project'), profile = join(scratch, 'profile'), temporary = join(scratch, 'temporary');
    for (const path of [workspace, profile, temporary]) await mkdir(path);
    const runtime = { root: resolve(fileURLToPath(new URL('../../../', import.meta.url))) };
    const node = process.env.YNX_WATCHER_TEST_NODE || process.execPath;
    const input = { node, lockHelper: node, runtime, context: { workspace, profile, temporary }, port: 49159 };
    const pathIdentities = await localWorkbenchPathIdentities({ ...input, helper: process.env.YNX_WATCHER_TEST_PATH_HELPER });
    const policy = localWorkbenchSandboxPolicy({ ...input, pathIdentities });
    const result = spawnSync('/usr/bin/sandbox-exec', ['-p', policy, node, '--test', fileURLToPath(import.meta.url)], {
      cwd: runtime.root, encoding: 'utf8', timeout: 30000,
      env: { PATH: '/usr/bin:/bin', OPENSSL_CONF: '/dev/null', HOME: profile, TMPDIR: temporary, YNX_WORKSPACE_MODE: 'local', YNX_LOCAL_WORKSPACE: workspace, YNX_WATCHER_TEST_CHILD: '1' },
    });
    console.log(result.stdout); if (result.stderr) console.error(result.stderr);
    assert.equal(result.status, 0, JSON.stringify({ status: result.status, signal: result.signal, error: result.error?.message }));
    await rm(scratch, { recursive: true });
  });
}
