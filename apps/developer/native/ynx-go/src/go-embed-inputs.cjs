'use strict';
const path = require('node:path');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);

// go list emits a stream of JSON objects with -deps, rather than one array.
function objects(text) {
  const result = []; let start = -1, depth = 0, quoted = false, escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (start < 0) { if (/\s/.test(c)) continue; if (c !== '{') throw Error('Invalid Go package listing.'); start = i; depth = 1; continue; }
    if (quoted) { if (escaped) escaped = false; else if (c === '\\') escaped = true; else if (c === '"') quoted = false; continue; }
    if (c === '"') quoted = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) { result.push(JSON.parse(text.slice(start, i + 1))); start = -1; }
  }
  if (start !== -1 || !result.length) throw Error('Invalid Go package listing.');
  return result;
}
async function listGoEmbedInputs(command, cwd, env, root, includeTests, signal) {
  const fields = 'Dir,EmbedFiles,EmbedPatterns,TestEmbedFiles,TestEmbedPatterns,XTestEmbedFiles,XTestEmbedPatterns,Error';
  const { stdout } = await execFile(command, ['list', '-e', '-deps', ...(includeTests ? ['-test'] : []), ...(env.GO111MODULE === 'on' ? ['-mod=readonly'] : []), '-json=' + fields, '.'], {
    cwd, env: { ...process.env, ...env }, signal, timeout: 30000, maxBuffer: 16 * 1024 * 1024,
  });
  const files = new Set(), patternDirectories = new Set();
  for (const pkg of objects(stdout)) {
    if (typeof pkg.Dir !== 'string' || !path.isAbsolute(pkg.Dir)) continue;
    const relative = path.relative(root, pkg.Dir);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) continue;
    if ([pkg.EmbedPatterns, ...(includeTests ? [pkg.TestEmbedPatterns, pkg.XTestEmbedPatterns] : [])].some(value => Array.isArray(value) && value.length)) patternDirectories.add(pkg.Dir);
    if (pkg.Error && /pattern .*: (?:no matching files found|cannot embed)/i.test(String(pkg.Error.Err || '')))
      throw Error('Go embedded resources are unavailable. Save the original resource files before running.');
    const names = [pkg.EmbedFiles, ...(includeTests ? [pkg.TestEmbedFiles, pkg.XTestEmbedFiles] : [])];
    for (const group of names) {
      if (group === undefined) continue;
      if (!Array.isArray(group)) throw Error('Invalid Go embedded resource listing.');
      for (const name of group) {
        if (typeof name !== 'string' || !name || path.isAbsolute(name) || name.split('/').some(part => !part || part === '.' || part === '..')) throw Error('Invalid Go embedded resource listing.');
        const file = path.resolve(pkg.Dir, ...name.split('/')), inside = path.relative(root, file);
        if (!inside || inside === '..' || inside.startsWith('..' + path.sep) || path.isAbsolute(inside)) throw Error('Invalid Go embedded resource listing.');
        files.add(file);
      }
    }
  }
  const result = [...files].sort();
  Object.defineProperty(result, 'patternDirectories', { value: [...patternDirectories] });
  return result;
}
module.exports = { listGoEmbedInputs };
