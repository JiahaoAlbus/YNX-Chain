'use strict';
const { dirname, basename, extname, join, isAbsolute } = require('node:path');
const installed = new WeakSet();

// The old generated task sends compiler output directly to the source's
// extensionless sibling. Reject that exact resolved command even if the
// configuration was replaced after the frontend resolved it.
function unsafeLegacyBuild(config) {
  const c = config?.label === 'YNX: Build active C';
  if (!c && config?.label !== 'YNX: Build active C++') return false;
  if ((config.executionType || config.type) !== 'process' ||
      config.command !== '/Library/Developer/CommandLineTools/usr/bin/' + (c ? 'clang' : 'clang++') ||
      !Array.isArray(config.args) || config.args.length !== 9) return false;
  const a = config.args;
  if (a[0] !== (c ? '-std=c11' : '-std=c++17') || a[1] !== '-fmessage-length=0' || a[2] !== '-isysroot' ||
      typeof a[3] !== 'string' || !a[3].startsWith('/Library/Developer/CommandLineTools/SDKs/') ||
      a[4] !== '-g' || a[5] !== '-O0' || typeof a[6] !== 'string' || a[7] !== '-o' || typeof a[8] !== 'string') return false;
  if (a[6] === '${file}' && a[8] === '${fileDirname}/${fileBasenameNoExtension}') return true;
  const extension = extname(a[6]);
  return isAbsolute(a[6]) && a[8] === join(dirname(a[6]), basename(a[6], extension));
}
function install(prototype) {
  if (installed.has(prototype)) return;
  installed.add(prototype);
  const original = prototype.run;
  prototype.run = function (config, ...args) {
    if (unsafeLegacyBuild(config)) throw Error('The legacy C/C++ build could overwrite a project file. Use Build C/C++ File or configure a safe build output.');
    return original.call(this, config, ...args);
  };
}
module.exports = { install, unsafeLegacyBuild };
