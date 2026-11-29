'use strict';
// Theia splits terminal strings into separately UTF-8 encoded RPC messages.
// Keep a UTF-16 surrogate pair in the same message at each split boundary.
const installed = new WeakSet();
function endOfChunk(value, start, size) {
  let end = Math.min(value.length, start + size);
  if (end < value.length && end > start && /[\uD800-\uDBFF]/.test(value[end - 1]) && /[\uDC00-\uDFFF]/.test(value[end])) end--;
  // A one-code-unit limit cannot hold a supplementary character. Progress
  // with the complete pair rather than emitting two invalid messages.
  return end === start ? Math.min(value.length, start + 2) : end;
}
function installOn(prototype) {
  if (installed.has(prototype)) return;
  if (typeof prototype.emitBufferedChunk !== 'function' || typeof prototype.flush !== 'function') throw Error('Review the retained terminal output buffering contract.');
  installed.add(prototype);
  prototype.emitBufferedChunk = function () {
    const value = this.buffer;
    if (value === undefined) return;
    const end = endOfChunk(value, 0, this.maxChunkSize);
    this.buffer = end < value.length ? value.slice(end) : undefined;
    this.timeout = this.buffer === undefined ? undefined : setTimeout(() => this.emitBufferedChunk(), this.emitInterval);
    this.onDataEmitter.fire(value.slice(0, end));
  };
  prototype.flush = function () {
    if (this.buffer === undefined) return;
    clearTimeout(this.timeout);
    const value = this.buffer; this.buffer = undefined; this.timeout = undefined;
    for (let start = 0; start < value.length;) {
      const end = endOfChunk(value, start, this.maxChunkSize);
      this.onDataEmitter.fire(value.slice(start, end)); start = end;
    }
  };
}
function install() { installOn(require('@theia/terminal/lib/node/buffering-stream').StringBufferingStream.prototype); }
module.exports = { install, installOn };
