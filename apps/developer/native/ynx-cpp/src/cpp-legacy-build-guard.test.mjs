import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const runtime = createRequire(new URL('../../../runtime/theia/package.json', import.meta.url));
const { taskConfiguration, installedCompiler } = require('./build-tasks.cjs');
const { install, unsafeLegacyBuild } = require('../../../runtime/ynx-workbench/lib/cpp-legacy-build-guard');
const { TaskServerImpl } = runtime('@theia/task/lib/node/task-server');
// Load the actual resolver method without its browser-only DOM dependencies.
const resolverSource = readFileSync(runtime.resolve('@theia/task/lib/browser/process/process-task-resolver'), 'utf8');
const resolverMethod = resolverSource.slice(resolverSource.indexOf('    async resolveTask(taskConfig) {'), resolverSource.indexOf('\n    }\n};') + 6);
const createResolver = Function('uri_1', `return ({${resolverMethod}})`);
const taskServiceSource = readFileSync(runtime.resolve('@theia/task/lib/browser/task-service'), 'utf8');
const runResolvedSource = taskServiceSource.slice(taskServiceSource.indexOf('    async runResolvedTask(resolvedTask, option) {'), taskServiceSource.indexOf('\n    getCustomizeProblemMatcherItems()'));
const createTaskService = Function('common_1', `return ({${runResolvedSource}})`);

test('actual Theia resolver and task server refuse the legacy output but admit a distinct custom build', async t => {
  const root = await mkdtemp('/private/tmp/ynx-direct-guard-');
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'main.cpp'), existing = join(root, 'main');
  await writeFile(source, 'int main(){return 0;}\n'); await writeFile(existing, 'project data');
  const tool = await installedCompiler({ clangd: '/Library/Developer/CommandLineTools/usr/bin/clangd', sysroot: '/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk', language: 'cpp' });
  const original = taskConfiguration(tool).tasks[0];
  const resolver = createResolver({ default: class URI {} });
  resolver.workspaceService = { getWorkspaceRootUri: () => undefined };
  resolver.variableResolverService = { resolve: async value => {
    const substitute = v => v.replaceAll('${fileDirname}', root).replaceAll('${fileBasenameNoExtension}', 'main').replaceAll('${file}', source);
    return Array.isArray(value) ? value.map(substitute) : typeof value === 'string' ? substitute(value) : value;
  } };
  const resolved = await resolver.resolveTask(original);
  const configPath = join(root, 'configuration.json');
  await writeFile(configPath, JSON.stringify(original));
  await writeFile(configPath, 'changed user configuration');
  install(TaskServerImpl.prototype);
  const server = new TaskServerImpl(); let dispatches = 0, compiled;
  server.runnerRegistry = { getRunner: () => ({ run: async config => {
    dispatches++; compiled = spawnSync(config.command, config.args, { cwd: root, encoding: 'utf8' }); throw Error('fixture runner completed');
  } }) };
  assert.throws(() => server.run(resolved, 'local'), /could overwrite a project file/);
  assert.equal(dispatches, 0); assert.equal(await readFile(existing, 'utf8'), 'project data');
  assert.equal(await readFile(configPath, 'utf8'), 'changed user configuration');
  const messages = [], service = createTaskService({ nls: { localize: (_key, _fallback, label, detail) => `${label}: ${detail}` } });
  Object.assign(service, { terminalPreferences: {}, taskServer: server, getContext: () => 'local', logger: { error() {} }, messageService: { error: message => messages.push(message) } });
  assert.equal(await service.runResolvedTask(resolved), undefined);
  assert.match(messages[0], /could overwrite a project file.*Build C\/C\+\+ File/);
  assert.equal(dispatches, 0);
  const custom = { ...resolved, label: 'My safe build', args: [...resolved.args.slice(0, -1), join(root, 'my-output')] };
  await assert.rejects(server.run(custom, 'local'), /fixture runner completed/);
  assert.equal(dispatches, 1); assert.equal(compiled.status, 0, compiled.stderr); assert.equal(await readFile(existing, 'utf8'), 'project data');
  assert.equal(unsafeLegacyBuild({ ...resolved, args: [...resolved.args.slice(0, -1), join(root, 'safe-output')] }), false);
  assert.equal(unsafeLegacyBuild(taskConfiguration({ ...tool, compiler: tool.compiler.replace('clang++', 'clang'), language: 'c' }).tasks[0]), true);
});
