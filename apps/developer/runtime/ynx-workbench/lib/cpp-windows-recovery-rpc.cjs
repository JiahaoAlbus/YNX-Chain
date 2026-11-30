'use strict';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function createRecoveryRpc(channel) {
  return Object.freeze({ async call(frame) {
    if (!frame || Object.getPrototypeOf(frame) !== Object.prototype || Buffer.byteLength(JSON.stringify(frame)) > 65536) throw Error('Invalid original task recovery request.');
    const op = frame.op, keys = Object.keys(frame).sort().join(',');
    if (op === 'list' && keys === 'op') return channel.call(frame);
    if (!UUID.test(frame.request || '')) throw Error('Invalid original task recovery identity.');
    const valid = op === 'inspect' && keys === 'cursor,op,request' && Number.isSafeInteger(frame.cursor) && frame.cursor >= 0 ||
      op === 'input' && keys === 'data,op,request' && typeof frame.data === 'string' && Buffer.byteLength(frame.data) <= 16384 ||
      op === 'resize' && keys === 'cols,op,request,rows' && Number.isInteger(frame.cols) && frame.cols >= 1 && frame.cols <= 1000 && Number.isInteger(frame.rows) && frame.rows >= 1 && frame.rows <= 1000 ||
      (op === 'cancel' || op === 'ack') && keys === 'op,request';
    if (!valid) throw Error('Original task operation is unavailable.');
    try { return await channel.call(frame); }
    catch (error) {
      // Error properties do not reliably survive both RPC boundaries. Only
      // the transport can prove that a control never left its queue.
      if ((op === 'input' || op === 'resize') && error?.sent === false) return { op: 'not-sent', request: frame.request };
      throw error;
    }
  } });
}
module.exports = { createRecoveryRpc };
