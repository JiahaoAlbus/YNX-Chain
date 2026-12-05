'use strict';
const fs = require('node:fs');
const { join, dirname, relative, isAbsolute } = require('node:path');
const { fileURLToPath } = require('node:url');
const { createCppTaskIntent } = require('./cpp-task-intent.cjs');
const TYPE = 'ynx-cpp-build-v1';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const installed = new WeakSet(), productRunners = new WeakSet();
function privateDirectory(path) {
  const stat = fs.lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o077) || fs.realpathSync(path) !== path) throw Error('C/C++ build output identity is unavailable.');
}
function createProductBuildRunner(processRunner, env) {
  const journal = createCppTaskIntent(env);
  const runner = { async run(config, context) {
    const local = env.YNX_WORKSPACE_MODE === 'local', root = local ? env.YNX_LOCAL_WORKSPACE : env.YNX_CORE_WORKSPACE;
    const request = config?.__ynxExecutionRequest, outputId = config?.__ynxCppOutputId, args = config?.args;
    if (process.platform !== 'darwin' || config?.type !== TYPE || config.executionType !== 'process' || config._source !== 'YNX C/C++' ||
        config.__ynxCppSupervision !== 1 || !UUID.test(request || '') || !UUID.test(outputId || '') ||
        typeof config._scope !== 'string' || fileURLToPath(config._scope) !== root || !Array.isArray(args) || args.length !== 9 ||
        config.windows || config.osx || config.linux || config.options?.shell || config.options?.env && Object.keys(config.options.env).length)
      throw Error('C/C++ product build admission is unavailable.');
    const c = config.command === '/Library/Developer/CommandLineTools/usr/bin/clang';
    if ((!c && config.command !== '/Library/Developer/CommandLineTools/usr/bin/clang++') || args[0] !== (c ? '-std=c11' : '-std=c++17') ||
        args[1] !== '-fmessage-length=0' || args[2] !== '-isysroot' || typeof args[3] !== 'string' ||
        !args[3].startsWith('/Library/Developer/CommandLineTools/SDKs/') || args[4] !== '-g' || args[5] !== '-O0' ||
        typeof args[6] !== 'string' || args[7] !== '-o' || typeof args[8] !== 'string') throw Error('C/C++ product build arguments are invalid.');
    journal.assertPrepared(request);
    const source = fs.realpathSync(args[6]), path = relative(root, source);
    if (source !== args[6] || !path || path === '..' || path.startsWith('../') || isAbsolute(path) || config.options?.cwd !== dirname(source))
      throw Error('C/C++ build source does not match the project.');
    const sdk = fs.lstatSync(args[3]), compiler = fs.statSync(config.command);
    if (!sdk.isDirectory() || sdk.isSymbolicLink() || fs.realpathSync(args[3]) !== args[3] || sdk.uid !== 0 || (sdk.mode & 0o022) || !compiler.isFile() || compiler.uid !== 0 || (compiler.mode & 0o022))
      throw Error('C/C++ build toolchain is not trusted.');
    const parent = local ? env.TMPDIR : env.THEIA_CONFIG_DIR;
    if (local && (typeof parent !== 'string' || dirname(parent) !== '/private/tmp/yi-' + process.getuid() || !/^[a-f0-9]{8}-[A-Za-z0-9]{6}$/.test(require('node:path').basename(parent)))) throw Error('C/C++ build session is unavailable.');
    privateDirectory(parent);
    const outputDir = join(parent, (local ? 'cpp-' : 'ynx-cpp-output-') + outputId);
    privateDirectory(outputDir);
    if (args[8] !== join(outputDir, 'program')) throw Error('C/C++ build output does not match its request.');
    try { fs.lstatSync(args[8]); throw Error('C/C++ build output already exists.'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return processRunner.run(config, context);
  } };
  productRunners.add(runner); return runner;
}
function installMissingRunnerGuard(prototype) {
  if (installed.has(prototype)) return;
  installed.add(prototype); const original = prototype.run;
  prototype.run = function (config, ...args) {
    if (config?.type === TYPE && !productRunners.has(this.runnerRegistry?.getRunner(TYPE))) throw Error('C/C++ product build runner is unavailable.');
    return original.call(this, config, ...args);
  };
}
module.exports = { TYPE, createProductBuildRunner, installMissingRunnerGuard };
