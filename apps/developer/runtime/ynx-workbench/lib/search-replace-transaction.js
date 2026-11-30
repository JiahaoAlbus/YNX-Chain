// Route multi-file search replacements through the same workspace history as
// extension edits. Saving remains a separate operation; a save error must not
// discard the search results or pretend that all files reached disk.
const activeReplacements = new Set(), retainedModels = new Map();
function releaseCleanModel(record) {
  if (record.document.dirty !== false) return;
  try { record.reference.dispose(); } catch { return; }
  retainedModels.delete(record.document);
  try { record.listener?.dispose(); } catch {}
}
function retainDirtyModel(reference) {
  const document = reference.object, prior = retainedModels.get(document);
  if (prior) { try { reference.dispose(); } catch {} return; }
  const record = { document, reference }; retainedModels.set(document, record);
  try { if (typeof document.onDirtyChanged === 'function') record.listener = document.onDirtyChanged(() => releaseCleanModel(record)); } catch {}
  releaseCleanModel(record);
}
function assertNoPendingSearchReplacements() {
  for (const record of [...retainedModels.values()]) releaseCleanModel(record);
  if (activeReplacements.size || retainedModels.size) throw Error('Search replacement has unsaved or unconfirmed files. Open them from the search results and save or revert before closing.');
}
function collectMatches(nodes, isFile, isLine) {
  const rows = [];
  const visit = node => {
    if (isLine(node)) rows.push(node);
    else if (isFile(node) || Array.isArray(node?.children)) for (const child of node.children || []) visit(child);
  };
  for (const node of nodes) visit(node);
  return rows;
}
function expectedMatch(row) {
  const preview = typeof row.lineText === 'string' ? { text: row.lineText, character: row.character } : row.lineText;
  return preview.text.slice(preview.character - 1, preview.character - 1 + row.length);
}
async function replaceBatch(widget, node, dependencies) {
  if (widget.ynxReplacing) return;
  const nodes = node ? [node] : Array.from(widget.resultTree.values());
  const rows = collectMatches(nodes, dependencies.isFile, dependencies.isLine);
  if (new Set(rows.map(row => row.fileUri)).size < 2) return dependencies.original.call(widget, node);
  widget.ynxReplacing = true;
  const operation = {}; activeReplacements.add(operation);
  const replacement = widget._replaceTerm, query = widget.searchTerm;
  const references = []; let dispatched = false;
  try {
    const targets = rows.map(row => ({ resource: row.fileUri, expected: expectedMatch(row), range: dependencies.range(row, widget.findEndCharacterPosition(row)) }));
    if (!await widget.confirmReplaceAll(rows.length, new Set(targets.map(row => row.resource)).size, replacement)) return;
    if (widget.searchTerm !== query || widget._replaceTerm !== replacement) throw Error('Search or replacement changed. Review the results again.');
    const models = new Map(), documents = new Map(), versions = new Map();
    for (const target of targets) {
      if (!models.has(target.resource)) {
        const ref = await widget.ynxSearchWorkspace.textModelService.createModelReference(dependencies.uri(target.resource));
        references.push(ref); documents.set(target.resource, ref.object); models.set(target.resource, ref.object.textEditorModel);
        versions.set(target.resource, ref.object.textEditorModel.getVersionId());
      }
      const model = models.get(target.resource);
      if (model.getValueInRange(target.range) !== target.expected) throw Error('A search match changed. Refresh the search before replacing.');
    }
    for (const [resource, model] of models) if (model.getVersionId() !== versions.get(resource)) throw Error('A search document changed. Refresh the search before replacing.');
    // Opening models may await disk or an extension. A newer search or edit to
    // the replacement field must not inherit the old confirmation.
    if (widget.searchTerm !== query || widget._replaceTerm !== replacement) throw Error('Search or replacement changed. Review the results again.');
    const edits = targets.map(target => dependencies.edit(target, replacement, versions.get(target.resource)));
    dispatched = true;
    const result = await widget.ynxSearchWorkspace.applyBulkEdit(edits);
    if (!result.isApplied) throw Error(result.ariaSummary || 'The workspace replacement could not be applied.');
    const appliedVersions = new Map([...models].map(([resource, model]) => [resource, model.getVersionId()]));
    await widget.ynxSearchWorkspace.saveAll(new Set(targets.map(target => target.resource)));
    // Theia's saveAll resolves even if an individual model swallowed a save
    // error. Keep the old matches if persistence or the saved version is not
    // confirmed; the in-memory replacement remains available to the user.
    for (const [resource, document] of documents) if (document.dirty !== false || models.get(resource).getVersionId() !== appliedVersions.get(resource))
      throw Error('Some replacements could not be confirmed as saved or changed during saving. Review the open files and search results.');
    // Remove the precise old matches, rather than a root which a new search
    // may have populated while the save was pending.
    for (const row of rows) if (row.parent?.children?.includes(row)) widget.removeNode(row);
  } catch (error) {
    try { Promise.resolve(widget.ynxSearchMessages.error(error?.message || 'The workspace replacement could not be completed.')).catch(() => {}); } catch {}
  } finally {
    try {
      for (const ref of references.reverse()) {
        if (dispatched && ref.object.dirty !== false) retainDirtyModel(ref);
        else try { ref.dispose(); } catch {}
      }
    } finally { activeReplacements.delete(operation); widget.ynxReplacing = false; }
  }
}
function install() {
  const { inject } = require('@theia/core/shared/inversify');
  const { MonacoWorkspace } = require('@theia/monaco/lib/browser/monaco-workspace');
  const { MessageService } = require('@theia/core/lib/common/message-service');
  const { SearchInWorkspaceResultTreeWidget: Widget, SearchInWorkspaceFileNode, SearchInWorkspaceResultLineNode } = require('@theia/search-in-workspace/lib/browser/search-in-workspace-result-tree-widget');
  const { ResourceTextEdit } = require('@theia/monaco-editor-core/esm/vs/editor/browser/services/bulkEditService');
  const { URI } = require('@theia/monaco-editor-core/esm/vs/base/common/uri');
  const { Range } = require('@theia/monaco-editor-core/esm/vs/editor/common/core/range');
  const marker = Symbol.for('ynx.search-replace-transaction.v1');
  if (Widget.prototype[marker]) return;
  inject(MonacoWorkspace)(Widget.prototype, 'ynxSearchWorkspace');
  inject(MessageService)(Widget.prototype, 'ynxSearchMessages');
  const original = Widget.prototype.replace;
  Widget.prototype.replace = function (node) {
    return replaceBatch(this, node, {
      original, isFile: SearchInWorkspaceFileNode.is, isLine: SearchInWorkspaceResultLineNode.is,
      uri: value => URI.parse(value),
      range: (row, end) => new Range(row.line, row.character, end.line + 1, end.character + 1),
      edit: (target, text, version) => new ResourceTextEdit(URI.parse(target.resource), { range: target.range, text }, version),
    });
  };
  Object.defineProperty(Widget.prototype, marker, { value: true });
}
module.exports = { collectMatches, expectedMatch, replaceBatch, assertNoPendingSearchReplacements, install };
