'use strict';
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function createRecoveryRpc(channel) {
  return Object.freeze({ async call(frame) {
    try {
      if (!frame || Object.getPrototypeOf(frame) !== Object.prototype) throw Error('invalid frame');
      const encoded=JSON.stringify(frame);
      if (typeof encoded !== 'string' || Buffer.byteLength(encoded) > 65536) throw Error('invalid frame');
      frame=JSON.parse(encoded);
      if (!frame || Array.isArray(frame) || typeof frame !== 'object') throw Error('invalid frame');
    } catch { throw Error('Invalid original task recovery request.'); }
    const op = frame.op, request = frame.request, keys = Object.keys(frame).sort().join(',');
    if (op === 'list' && keys === 'op') return channel.call(frame);
    if (!UUID.test(request || '')) throw Error('Invalid original task recovery identity.');
    const tracked = UUID.test(frame.controlId || '');
    const valid = op === 'inspect' && keys === 'cursor,op,request' && Number.isSafeInteger(frame.cursor) && frame.cursor >= 0 ||
      op === 'input' && (keys === 'data,op,request' || tracked && keys === 'controlId,data,op,request') && typeof frame.data === 'string' && Buffer.byteLength(frame.data) <= 16384 ||
      op === 'resize' && (keys === 'cols,op,request,rows' || tracked && keys === 'cols,controlId,op,request,rows') && Number.isInteger(frame.cols) && frame.cols >= 1 && frame.cols <= 1000 && Number.isInteger(frame.rows) && frame.rows >= 1 && frame.rows <= 1000 ||
      op === 'control-observed' && tracked && typeof frame.receiptToken === 'string' && UUID.test(frame.receiptToken) && keys === 'controlId,op,receiptToken,request' ||
      (op === 'cancel' || op === 'ack') && keys === 'op,request';
    if (!valid) throw Error('Original task operation is unavailable.');
    try { return await channel.call(frame); }
    catch (error) {
      // Error properties do not reliably survive both RPC boundaries. Only
      // the transport can prove that a control never left its queue.
      if ((op === 'input' || op === 'resize') && error?.sent === false) return { op: 'not-sent', request };
      throw error;
    }
  } });
}
module.exports = { createRecoveryRpc };
