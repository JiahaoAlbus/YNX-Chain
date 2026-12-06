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
  const push = prototype.push;
  if (typeof push !== 'function') throw Error('Review the retained terminal output buffering contract.');
  installed.add(prototype);
  const flushing = new WeakSet(), flushAgain = new WeakSet();
  const heldHigh = value => typeof value === 'string' && value.length === 1 && /[\uD800-\uDBFF]/.test(value);
  prototype.push = function (chunk) {
    const waiting = heldHigh(this.buffer) && this.timeout === undefined;
    const result = push.call(this, chunk);
    // A lone high surrogate is held without a timer until more output or an
    // explicit flush. The upstream push appends to a nonempty buffer without
    // starting a new timer, so resume it when the next event arrives.
    if (waiting && typeof chunk === 'string' && chunk.length && this.buffer !== undefined && this.timeout === undefined)
      this.timeout = setTimeout(() => this.emitBufferedChunk(), this.emitInterval);
    return result;
  };
  prototype.emitBufferedChunk = function () {
    const value = this.buffer;
    if (value === undefined) return;
    let end = endOfChunk(value, 0, this.maxChunkSize);
    // A UTF-16 pair may straddle separate asynchronous output events, not
    // merely chunks from one buffered value. Hold only the unresolved final
    // high surrogate; a close flush still emits any genuinely lone surrogate.
    if (end === value.length && /[\uD800-\uDBFF]/.test(value[end - 1] || '')) end--;
    this.buffer = end < value.length ? value.slice(end) : undefined;
    this.timeout = this.buffer === undefined || heldHigh(this.buffer) ? undefined : setTimeout(() => this.emitBufferedChunk(), this.emitInterval);
    if (end) this.onDataEmitter.fire(value.slice(0, end));
  };
  prototype.flush = function () {
    if (flushing.has(this)) { flushAgain.add(this); return; }
    flushing.add(this);
    try {
      do {
        flushAgain.delete(this);
        if (this.buffer === undefined) continue;
        clearTimeout(this.timeout);
        const value = this.buffer; this.buffer = undefined; this.timeout = undefined;
        for (let start = 0; start < value.length;) {
          const end = endOfChunk(value, start, this.maxChunkSize);
          this.onDataEmitter.fire(value.slice(start, end)); start = end;
        }
        // The channel closes immediately after flush returns. Output pushed
        // synchronously by a listener must be sent before that close too.
      } while (flushAgain.has(this) || this.buffer !== undefined);
    } finally { flushing.delete(this); flushAgain.delete(this); }
  };
}
function installRingOn(prototype) {
  if (installed.has(prototype)) return;
  if (typeof prototype.deq !== 'function') throw Error('Review the retained terminal ring-buffer contract.');
  installed.add(prototype);
  prototype.deq = function (size) {
    if (this.disposed) return;
    let bytes;
    do {
      // The retained ring's latin1 conversion is a reversible byte mapping,
      // even when the underlying circular buffer wraps mid-character. The
      // Readable's existing setEncoding decoder then handles partial UTF-8.
      bytes = this.ringBuffer.deq(this.reader, size, 'latin1');
      if (bytes !== undefined) this.more = this.push(Buffer.from(bytes, 'latin1'));
    } while (bytes !== undefined && this.more === true && this.disposed === false);
  };
}
function installRingBufferOn(prototype) {
  if (installed.has(prototype)) return;
  if (typeof prototype.incTail !== 'function' || typeof prototype.shouldIncPos !== 'function' || typeof prototype.deq !== 'function') throw Error('Review the retained terminal ring-buffer cursor contract.');
  installed.add(prototype);
  const deq = prototype.deq;
  prototype.deq = function(id, size = -1, encoding = 'utf8') {
    const position = this.readers.get(id);
    // The upstream wrapped branch reads to the physical end even when the
    // requested size is smaller, then advances only by the requested size.
    if (Number.isSafeInteger(size) && size > 0 && Number.isSafeInteger(position) && position > this.head &&
        size < this.maxSize - position) {
      const result = this.buffer.toString(encoding, position, position + size);
      this.readers.set(id, position + size);
      return result;
    }
    return deq.call(this, id, size, encoding);
  };
  prototype.incTails = function(size) {
    // Determine whether each reader was overwritten against the previous
    // write head, not the already-advanced retention tail.
    const head = this.head;
    this.tail = this.incTail(this.tail, size).newPos;
    for (const [id, position] of this.readers)
      if (position !== -1 && this.shouldIncPos(position, head, size)) this.readers.set(id, this.tail);
  };
}
function install() {
  installOn(require('@theia/terminal/lib/node/buffering-stream').StringBufferingStream.prototype);
  const { MultiRingBuffer, MultiRingBufferReadableStream } = require('@theia/process/lib/node/multi-ring-buffer');
  installRingBufferOn(MultiRingBuffer.prototype);
  installRingOn(MultiRingBufferReadableStream.prototype);
}
module.exports = { install, installOn, installRingOn, installRingBufferOn };
