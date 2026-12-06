'use strict';
// Capture the exact submatch emitted by the same ripgrep process. Theia's
// preview trims trailing whitespace, so that preview alone cannot establish
// which bytes a later replacement would change.
const { StringDecoder } = require('node:string_decoder');
const { AsyncLocalStorage } = require('node:async_hooks');
const installed = new WeakSet();
const MAX_BYTES = 8 * 1024 * 1024, MAX_RECORDS = 100000;
function installOn(prototype, FileUri) {
  if (installed.has(prototype)) return;
  if (typeof prototype.setClient !== 'function') throw Error('Review the search backend client contract.');
  const original = prototype.setClient, owners = new WeakMap();
  prototype.setClient = function(client) {
    if (!client || (typeof client !== 'object' && typeof client !== 'function')) {
      const owner = owners.get(this); if (owner) { owner.client = undefined; owner.session = undefined; }
      return original.call(this, client);
    }
    const server = this; let owner = owners.get(server);
    if (!owner) { owner = { records: new Map(), pending: new WeakMap(), searchContext: new AsyncLocalStorage() }; owners.set(server, owner); }
    owner.client = client; const session = owner.session = {};
    const { records, pending } = owner;
    if (!owner.installed) {
      const factory = server.rawProcessFactory, searches = server.ongoingSearches, set = searches?.set;
      if (typeof factory !== 'function' || typeof set !== 'function') throw Error('Review the search process ownership contract.');
      const search = server.search;
      if (typeof search !== 'function') throw Error('Review the search request ownership contract.');
      owner.installed = true;
      server.search = function(...args) { return owner.searchContext.run(owner.session || {}, () => search.apply(this, args)); };
      server.rawProcessFactory = function(...args) {
        const process = factory.apply(this, args), state = { session: owner.searchContext.getStore(), files: new Map(), bytes: 0, count: 0, buffer: '', decoder: new StringDecoder('utf8'), failed: false };
        pending.set(process, state);
        // The retained server does not consume stderr. Capture only a bounded
        // prefix and expose a fixed message, never raw subprocess output.
        if (process.errorStream?.on) {
          state.stderr = '';
          process.errorStream.on('data', chunk => {
            if (state.stderr.length < 8192) state.stderr += String(chunk).slice(0, 8192 - state.stderr.length);
          });
        }
        // stdout can end before ripgrep's exit status is known. The retained
        // server otherwise presents invalid expressions and I/O failures as
        // successful empty searches. Codes 0 and 1 mean matches/no matches.
        if (typeof process.onClose === 'function') state.closed = new Promise(resolve => process.onClose(resolve));
        if (typeof process.kill === 'function') {
          const kill = process.kill;
          process.kill = function(...args) { state.killed = true; return kill.apply(this, args); };
        }
        const read = value => value && typeof value.text === 'string' ? value.text : value && typeof value.bytes === 'string' ? Buffer.from(value.bytes, 'base64').toString() : undefined;
        const capture = chunk => {
          if (state.failed) return;
          try {
            state.buffer += typeof chunk === 'string' ? chunk : state.decoder.write(chunk);
            if (Buffer.byteLength(state.buffer) > MAX_BYTES) throw Error('search evidence limit');
            for (let end; (end = state.buffer.indexOf('\n')) >= 0;) {
              const line = state.buffer.slice(0, end); state.buffer = state.buffer.slice(end + 1);
              const event = JSON.parse(line);
              if (event.type === 'begin') {
                const file = read(event.data?.path); state.current = undefined;
                if (typeof file === 'string') { const uri = FileUri.create(file).toString(), group = { uri, matches: new Map(), bytes: 0, count: 0 }; let queue = state.files.get(uri); if (!queue) state.files.set(uri, queue = []); queue.push(group); state.current = group; }
                continue;
              }
              if (event.type === 'end') { state.current = undefined; continue; }
              if (event.type !== 'match') continue;
              const file = read(event.data?.path), text = read(event.data?.lines), lineNumber = event.data?.line_number;
              if (typeof file !== 'string' || typeof text !== 'string' || !Number.isSafeInteger(lineNumber) || !Array.isArray(event.data?.submatches)) continue;
              const uri = FileUri.create(file).toString(), group = state.current, bytes = Buffer.from(text);
              if (!group || group.uri !== uri) continue;
              for (const hit of event.data.submatches) {
                const exact = read(hit.match);
                if (typeof exact !== 'string' || !Number.isSafeInteger(hit.start) || hit.start < 0 || hit.start > bytes.length) continue;
                const size = Buffer.byteLength(exact); state.bytes += size; group.bytes += size; group.count++; if (++state.count > MAX_RECORDS || state.bytes > MAX_BYTES) throw Error('search evidence limit');
                const prefix = bytes.subarray(0, hit.start).toString(), character = prefix.length + 1;
                const key = JSON.stringify([lineNumber, character, exact.length]);
                const newline = prefix.lastIndexOf('\n'); let position;
                if (newline >= 0) {
                  const line = lineNumber + (prefix.match(/\n/g) || []).length, column = prefix.length - newline;
                  let lineText = text.slice(newline + 1).trimEnd();
                  if (lineText.length > 300) {
                    const start = Math.max(column - 1 - 25, 0), lead = start >= 25 ? '...' : '';
                    lineText = { text: lead + lineText.substring(start, start + 25 + exact.length + 70), character: column - start + lead.length };
                  }
                  position = { line, character: column, lineText };
                }
                const value = { exact, position };
                if (group.matches.has(key) && group.matches.get(key)?.exact !== exact) group.matches.set(key, null); else if (!group.matches.has(key)) group.matches.set(key, value);
              }
            }
          } catch { state.failed = true; state.files.clear(); state.buffer = ''; }
        };
        // Observe each chunk immediately before Theia consumes it. Attaching a
        // separate data listener here could start a readable stream before
        // Theia has registered its own listener and lose early output.
        const stream = process.outputStream, on = stream.on;
        let attached = false;
        stream.on = function(event, listener) {
          if (event === 'data' && !attached) {
            attached = true;
            return on.call(this, event, function(chunk, ...args) {
              // Both the evidence collector and Theia's JSON parser must see
              // the same streaming UTF-8 text. Buffer.toString per chunk can
              // otherwise corrupt a filename split inside a character.
              const text = typeof chunk === 'string' ? chunk : state.decoder.write(chunk);
              capture(text); return listener.call(this, text, ...args);
            });
          }
          return on.apply(this, arguments);
        };
        return process;
      };
      searches.set = function(id, process) { const state = pending.get(process); if (state) records.set(id, state); return set.call(this, id, process); };
    }
    const wrapped = new Proxy(client, { get(target, key) {
      if (key === 'onResult') return (id, result) => {
        const state = records.get(id); if (state?.session && state.session !== session) return;
        const queue = state && !state.failed && state.files.get(result?.fileUri), group = queue?.shift();
        if (group && Array.isArray(result.matches)) {
          result = { ...result, matches: result.matches.map(hit => {
            const evidence = group.matches.get(JSON.stringify([hit.line, hit.character, hit.length]));
            if (!evidence) return hit;
            const corrected = { ...hit, ...evidence.position, __ynxOriginalMatch: evidence.exact };
            if (!evidence.position && hit.lineText && typeof hit.lineText === 'object' && typeof hit.lineText.text === 'string') {
              const start = Math.max(hit.character - 1 - 25, 0), lead = start >= 25 ? 3 : 0;
              corrected.lineText = { ...hit.lineText, character: hit.character - start + lead };
            }
            return corrected;
          }) };
          state.bytes -= group.bytes; state.count -= group.count; if (!queue.length) state.files.delete(result.fileUri);
        }
        return target.onResult(id, result);
      };
      if (key === 'onDone') return (id, error) => {
        const state = records.get(id); records.delete(id);
        if (state?.session && state.session !== session) return;
        if (error || !state?.closed) return target.onDone(id, error);
        void state.closed.then(({code, signal} = {}) => {
          const failure = signal && !state.killed ? 'Search process terminated unexpectedly.' :
            !signal && Number.isInteger(code) && code > 1 ?
              (/^rg: regex parse error:\r?$/m.test(state.stderr || '') ? 'Invalid search regular expression.' : `Search process failed (exit code ${code}).`) :
            !signal && !Number.isInteger(code) && !state.killed ? 'Search process outcome is unconfirmed.' : undefined;
          if (owner.session === session) target.onDone(id, failure);
        });
      };
      const value = Reflect.get(target, key, target); return typeof value === 'function' ? value.bind(target) : value;
    } });
    return original.call(server, wrapped);
  };
  installed.add(prototype);
}
function install() { installOn(require('@theia/search-in-workspace/lib/node/ripgrep-search-in-workspace-server').RipgrepSearchInWorkspaceServer.prototype, require('@theia/core/lib/common/file-uri').FileUri); }
module.exports = { install, installOn };
