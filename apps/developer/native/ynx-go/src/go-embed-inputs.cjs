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
  const files = new Set(), patternDirectories = new Set(), patternRecords = [];
  for (const pkg of objects(stdout)) {
    if (typeof pkg.Dir !== 'string' || !path.isAbsolute(pkg.Dir)) continue;
    const relative = path.relative(root, pkg.Dir);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) continue;
    for (const patterns of [pkg.EmbedPatterns, ...(includeTests ? [pkg.TestEmbedPatterns, pkg.XTestEmbedPatterns] : [])]) {
      if (patterns === undefined) continue;
      if (!Array.isArray(patterns) || patterns.some(pattern => typeof pattern !== 'string')) throw Error('Invalid Go embedded resource listing.');
      if (patterns.length) { patternDirectories.add(pkg.Dir); patternRecords.push({ directory: pkg.Dir, patterns }); }
    }
    if (pkg.Error && /pattern .*: (?:no matching files found|cannot embed)/i.test(String(pkg.Error.Err || ''))) {
      const error = Error('Go embedded resources are unavailable. Save the original resource files before running.', { cause: Error(String(pkg.Error.Err)) });
      error.code = 'YNX_GO_EMBED_UNAVAILABLE';
      throw error;
    }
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
  Object.defineProperty(result, 'patternRecords', { value: patternRecords });
  return result;
}
// This is a conservative precheck, not an implementation of Go's globbing.
// A literal pattern can name a directory; for wildcard patterns only the
// fixed prefix and suffix are used, so uncertain matches are rejected safely.
function couldMatchGoEmbed(file, records) {
  return records.some(({ directory, patterns }) => {
    const relative = path.relative(directory, file).split(path.sep).join('/');
    if (!relative || relative === '..' || relative.startsWith('../') || path.isAbsolute(relative)) return false;
    return patterns.some(value => {
      const pattern = value.startsWith('all:') ? value.slice(4) : value;
      const wildcard = pattern.search(/[?*\[\\]/);
      if (wildcard < 0) return relative === pattern || relative.startsWith(pattern + '/');
      const last = Math.max(...['?', '*', '[', ']', '\\'].map(character => pattern.lastIndexOf(character)));
      const prefix = pattern.slice(0, wildcard), suffix = pattern.slice(last + 1);
      // A matched directory embeds descendants as well. Compare every
      // ancestor, not just the candidate's full path.
      const parts = relative.split('/');
      return parts.some((_part, index) => { const name = parts.slice(0, index + 1).join('/'); return name.startsWith(prefix) && name.endsWith(suffix); });
    });
  });
}
module.exports = { listGoEmbedInputs, couldMatchGoEmbed };
