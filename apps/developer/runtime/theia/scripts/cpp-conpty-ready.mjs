import { createHash } from 'node:crypto';

// Apply only to the locked node-pty JS used by the independent task owner.
// Its ready_datapipe event follows the completed native connection; waiting
// for first output deadlocks a child which starts by reading from stdin.
export const WINDOWS_TERMINAL_PIN = 'd6bc0912ecfaf2857651965f887a37bfeb04c745c075e8d10b31cbf661d3aef3';
export function transformConptyReady(source) {
  if (createHash('sha256').update(source).digest('hex') !== WINDOWS_TERMINAL_PIN) throw Error('The retained ConPTY terminal source changed.');
  const socket = "        _this._socket = _this._agent.outSocket;";
  if (source.split(socket).length !== 2) throw Error('The retained ConPTY input contract changed.');
  source = source.replace(socket, socket + "\n        _this._agent.inSocket.on('error', function (err) { _this.emit('ynxWriteError', err); });");
  const start = "            // Run deferreds and set ready state once the first data event is received.\n            _this._socket.once('data', function () {";
  const end = "\n            });\n            // Shutdown if `error` event is emitted.";
  if (source.split(start).length !== 2 || source.split(end).length !== 2) throw Error('The retained ConPTY readiness contract changed.');
  const begin = source.indexOf(start), finish = source.indexOf(end, begin);
  if (finish < begin) throw Error('The retained ConPTY readiness order changed.');
  const body = source.slice(begin + start.length, finish).replace('Wait until the first data event is fired then we can run deferreds.', 'The native data pipe is connected, so deferred input can run.');
  return source.slice(0, begin) + '            // The native data pipe is connected before this event.\n            (function () {' + body + '\n            })();\n            // Shutdown if `error` event is emitted.' + source.slice(finish + end.length);
}
