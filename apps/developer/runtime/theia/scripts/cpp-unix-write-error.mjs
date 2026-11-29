import {createHash} from 'node:crypto';

// Only the pinned node-pty closure is changed. The native binary is untouched.
// Report asynchronous write failures to the original task owner instead of
// logging and dropping them, so the control result remains explicitly unknown.
export const UNIX_TERMINAL_PIN='c3bb8dfceb9f99a5d7003041c0aff243eaa60f062538c88fc452c59ae516e74c';
export function transformUnixWriteError(source) {
 if(createHash('sha256').update(source).digest('hex')!==UNIX_TERMINAL_PIN)throw Error('The retained Unix PTY terminal source changed.');
 const edits=[
  ['new CustomWriteStream(term.fd, (encoding || undefined))',"new CustomWriteStream(term.fd, (encoding || undefined), function (err) { _this.emit('ynxWriteError', err); })"],
  ['function CustomWriteStream(_fd, _encoding) {','function CustomWriteStream(_fd, _encoding, _onWriteError) {\n        this._onWriteError = _onWriteError;'],
  ["console.error('Unhandled pty write error', err);",'_this._onWriteError(err);'],
 ];
 for(const [before,after] of edits){if(source.split(before).length!==2)throw Error('The retained Unix PTY write contract changed.');source=source.replace(before,after);}
 return source;
}
