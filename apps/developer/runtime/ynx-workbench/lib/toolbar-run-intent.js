'use strict';
// Only a short opaque ID crosses command listeners. The actual editor objects
// stay local and the original intent can be consumed at most once.
const pending = new Map();
let next = 0;
function issue(widget, owner) {
  if (pending.size >= 128 || !Number.isSafeInteger(next)) throw Error('Too many pending editor runs.');
  const editor = widget?.editor, document = editor?.document, uri = editor?.uri?.toString?.(), language = document?.languageId;
  if (editor?.uri?.scheme !== 'file' || typeof uri !== 'string' || !uri.startsWith('file:') || typeof language !== 'string') throw Error('No current-file runner is available for this editor.');
  const id = String(next++); pending.set(id, { widget, editor, document, uri, language, owner }); return id;
}
function consume(id, widget) {
  if (typeof id !== 'string') return false;
  const original = pending.get(id); pending.delete(id);
  return !!original && !original.owner?.stopped && original.widget === widget && !widget.isDisposed && widget.editor === original.editor &&
    widget.editor.document === original.document && widget.editor.uri?.scheme === 'file' &&
    widget.editor.uri.toString() === original.uri && widget.editor.document?.languageId === original.language;
}
function release(id) { pending.delete(id); }
module.exports = { issue, consume, release };
