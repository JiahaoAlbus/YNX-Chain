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
function retainDirtyModel(reference, resource) {
  const document = reference.object, prior = retainedModels.get(document);
  if (prior) { try { reference.dispose(); } catch {} return prior; }
  const record = { document, reference, resource }; retainedModels.set(document, record);
  try { if (typeof document.onDirtyChanged === 'function') record.listener = document.onDirtyChanged(() => releaseCleanModel(record)); } catch {}
  releaseCleanModel(record);
  return retainedModels.get(document);
}
async function reviewRetainedModels(records, dependencies) {
  let opened = false; const failures = [];
  for (const record of records) {
    if (retainedModels.get(record.document) !== record || record.document.dirty === false) continue;
    if (!record.opening) record.opening = Promise.resolve().then(async () => {
      if (retainedModels.get(record.document) !== record || record.document.dirty === false) return false;
      const editor = await dependencies.open(record.resource);
      if (editor?.editor?.document !== record.document) throw Error('The original unsaved model could not be opened. Search results and edits were retained.');
      return true;
    });
    try { opened = await record.opening || opened; } catch (error) { failures.push(error); }
  }
  if (opened && dependencies.backup) try { await dependencies.backup(); } catch (error) { failures.push(error); }
  if (failures.length) throw new AggregateError(failures, 'Some unsaved files or their draft backups could not be confirmed. Search results and edits were retained.');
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
function isCurrentSearchRow(widget, row) {
  const file = row.parent, root = file?.parent;
  return !!root && widget.resultTree.get(root.folderUri) === root && !!root.children?.includes(file) && !!file.children?.includes(row);
}
function searchRowSnapshot(row) {
  return [row.fileUri, row.line, row.character, row.length, typeof row.lineText === 'string' ? row.lineText : row.lineText?.text,
    typeof row.lineText === 'string' ? undefined : row.lineText?.character];
}
function sameSearchRow(row, snapshot) {
  return searchRowSnapshot(row).every((value, index) => value === snapshot[index]);
}
function findEditorMatches(document, searchTerm, searchOptions) {
  if (typeof document?.findMatches !== 'function') return [];
  const results = document.findMatches({ searchString: searchTerm, isRegex: !!searchOptions.useRegExp,
    matchCase: !!searchOptions.matchCase, matchWholeWord: !!searchOptions.matchWholeWord, limitResultCount: searchOptions.maxResults });
  return results.map(result => {
    const { start, end } = result.range;
    const range = { startLineNumber: start.line, startColumn: start.character, endLineNumber: end.line, endColumn: end.character };
    const text = document.textEditorModel.getValueInRange(range).replace(/\r\n/g, '\n'), lines = [];
    for (let line = start.line; line <= end.line; line++) lines.push(document.getLineContent(line));
    return { line: start.line, character: start.character, length: text.length, lineText: lines.join('\n') };
  });
}
function matchesCurrentSearch(document, range, query, options, defaultWordSeparators) {
  const model = document?.textEditorModel;
  if (typeof query !== 'string' || typeof model?.findNextMatch !== 'function' || !range ||
      ![range.startLineNumber, range.startColumn, range.endLineNumber, range.endColumn].every(Number.isSafeInteger)) return false;
  const separators = options.matchWholeWord ? document.editorPreferences?.['editor.wordSeparators'] ?? defaultWordSeparators : null;
  if (options.matchWholeWord && typeof separators !== 'string') return false;
  const match = model.findNextMatch(query, { lineNumber: range.startLineNumber, column: range.startColumn }, !!options.useRegExp, !!options.matchCase, separators, false);
  return !!match?.range && ['startLineNumber', 'startColumn', 'endLineNumber', 'endColumn'].every(key => match.range[key] === range[key]);
}
function buildRegexReplacement(document, range, query, options, replacement, parseReplaceString, defaultWordSeparators) {
  const model = document?.textEditorModel;
  const separators = options.matchWholeWord ? document.editorPreferences?.['editor.wordSeparators'] ?? defaultWordSeparators : null;
  if (options.matchWholeWord && typeof separators !== 'string' || typeof model?.findNextMatch !== 'function') throw Error('The original regular expression match is unavailable.');
  const match = model.findNextMatch(query, { lineNumber: range.startLineNumber, column: range.startColumn }, true, !!options.matchCase, separators, true);
  if (!match?.range || !Array.isArray(match.matches) || !['startLineNumber', 'startColumn', 'endLineNumber', 'endColumn'].every(key => match.range[key] === range[key]))
    throw Error('A search match changed. Refresh the search before replacing.');
  return parseReplaceString(replacement).buildReplaceString(match.matches, false);
}
function resolveMultilineMatch(document, row, query, options, defaultWordSeparators) {
  const model = document?.textEditorModel;
  if (typeof query !== 'string' || typeof model?.findNextMatch !== 'function' || typeof model?.getValueInRange !== 'function' ||
      !Number.isSafeInteger(row.line) || row.line < 1 || !Number.isSafeInteger(row.character) || row.character < 1 ||
      !Number.isSafeInteger(row.length) || row.length < 0) return undefined;
  const separators = options.matchWholeWord ? document.editorPreferences?.['editor.wordSeparators'] ?? defaultWordSeparators : null;
  if (options.matchWholeWord && typeof separators !== 'string') return undefined;
  const range = model.findNextMatch(query, { lineNumber: row.line, column: row.character }, !!options.useRegExp, !!options.matchCase, separators, false)?.range;
  if (!range || range.startLineNumber !== row.line || range.startColumn !== row.character) return undefined;
  const actual = model.getValueInRange(range), normalized = actual.replace(/\r\n/g, '\n');
  const preview = expectedMatch(row).replace(/\r\n/g, '\n');
  if (row.length !== actual.length && row.length !== normalized.length || !normalized.startsWith(preview)) return undefined;
  return range;
}
async function replaceBatch(widget, node, dependencies) {
  if (widget.ynxReplacing) return;
  const nodes = node ? [node] : Array.from(widget.resultTree.values());
  const rows = collectMatches(nodes, dependencies.isFile, dependencies.isLine);
  if (!rows.length) return dependencies.original.call(widget, node);
  const explicitRow = !!node && dependencies.isLine(node), explicitFile = !!node && dependencies.isFile(node), explicitEditor = explicitRow || explicitFile;
  widget.ynxReplacing = true;
  const operation = {}; activeReplacements.add(operation);
  const replacement = widget._replaceTerm, query = widget.searchTerm;
  const references = [], retained = []; let dispatched = false, failed = false, failure;
  try {
    const options = JSON.stringify(widget.searchOptions ?? null), searchOptions = JSON.parse(options);
    const snapshots = rows.map(searchRowSnapshot);
    const assertSearchCurrent = () => {
      const current = collectMatches(node ? [node] : Array.from(widget.resultTree.values()), dependencies.isFile, dependencies.isLine);
      if (widget.searchTerm !== query || widget._replaceTerm !== replacement || JSON.stringify(widget.searchOptions ?? null) !== options ||
          current.length !== rows.length || current.some((row, index) => row !== rows[index]) ||
          !rows.every((row, index) => isCurrentSearchRow(widget, row) && sameSearchRow(row, snapshots[index])))
        throw Error('Search or replacement changed. Review the results again.');
    };
    const targets = rows.map(row => ({ row, resource: row.fileUri, expected: expectedMatch(row), length: row.length, range: searchOptions?.multiline ? undefined : dependencies.range(row, widget.findEndCharacterPosition(row)) }));
    if (!explicitEditor && !await widget.confirmReplaceAll(rows.length, new Set(targets.map(row => row.resource)).size, replacement)) return;
    assertSearchCurrent();
    // Theia opens a selected file before replacing its results. Keep that
    // interaction, and ensure the visible editor is the model being edited.
    const opened = explicitEditor ? await widget.doOpen(rows[0]) : undefined;
    if (explicitEditor) assertSearchCurrent();
    const models = new Map(), documents = new Map(), versions = new Map();
    for (const target of targets) {
      if (!models.has(target.resource)) {
        const ref = await widget.ynxSearchWorkspace.textModelService.createModelReference(dependencies.uri(target.resource));
        references.push({ ref, resource: target.resource }); documents.set(target.resource, ref.object); models.set(target.resource, ref.object.textEditorModel);
        if (explicitEditor && opened?.editor?.document !== ref.object) throw Error('The original search editor changed. Review the results again.');
        versions.set(target.resource, ref.object.textEditorModel.getVersionId());
      }
      const model = models.get(target.resource);
      if (searchOptions?.multiline) {
        target.range = dependencies.resolveMultilineMatch?.(documents.get(target.resource), target.row, query, searchOptions);
        if (!target.range) throw Error('A search match changed. Refresh the search before replacing.');
        continue;
      }
      const actual = model.getValueInRange(target.range);
      // Equal match text is not enough for lookarounds, zero-width matches or
      // word boundaries: the surrounding search context may have changed.
      const contextual = searchOptions?.useRegExp === true || searchOptions?.matchWholeWord === true;
      const currentMatch = contextual && dependencies.findCurrentMatch?.(documents.get(target.resource), target.range, query, searchOptions);
      if (contextual && !currentMatch) throw Error('A search match changed. Refresh the search before replacing.');
      // Ripgrep previews trim trailing whitespace. For a literal query, an
      // exact full query at the original range can prove the missing suffix.
      const exactLiteral = widget.searchOptions?.useRegExp === false && widget.searchOptions?.matchWholeWord !== true &&
        target.expected.length < target.length && typeof query === 'string' && actual === query && actual.length === target.length;
      const exactContextual = currentMatch && target.expected.length < target.length && actual.length === target.length && actual.startsWith(target.expected);
      if (actual !== target.expected && !exactLiteral && !exactContextual) throw Error('A search match changed. Refresh the search before replacing.');
    }
    for (const target of targets) target.text = searchOptions?.useRegExp
      ? dependencies.expandReplacement(documents.get(target.resource), target.range, query, searchOptions, replacement) : replacement;
    for (const [resource, model] of models) if (model.getVersionId() !== versions.get(resource)) throw Error('A search document changed. Refresh the search before replacing.');
    // Opening models may await disk or an extension. A newer search or edit to
    // the replacement field must not inherit the old confirmation.
    assertSearchCurrent();
    const edits = targets.map(target => dependencies.edit(target, target.text, versions.get(target.resource)));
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
    if (explicitRow) {
      // Recompute the file's matches from its actual document. Shifting only
      // same-line columns misses multiline edits, regex lengths and previews.
      if (widget.searchTerm === query && widget._replaceTerm === replacement && JSON.stringify(widget.searchOptions ?? null) === options &&
          isCurrentSearchRow(widget, rows[0]) && sameSearchRow(rows[0], snapshots[0])) {
        try { widget.searchActiveEditor(opened, query, searchOptions); }
        catch (error) { throw Error('Replacement was saved, but search results could not be refreshed. Search again.', { cause: error }); }
      }
      return;
    }
    // Remove the precise old matches, rather than a root which a new search
    // may have populated while the save was pending.
    for (const [index, row] of rows.entries()) {
      // Theia removes an empty root by URI, not by identity. An old detached
      // root with the same URI must never remove a newer search result tree.
      if (isCurrentSearchRow(widget, row) && sameSearchRow(row, snapshots[index])) widget.removeNode(row);
    }
  } catch (error) {
    failed = true; failure = error;
  } finally {
    try {
      for (const { ref, resource } of references.reverse()) {
        if (dispatched && ref.object.dirty !== false) { const record = retainDirtyModel(ref, resource); if (record) retained.push(record); }
        else try { ref.dispose(); } catch {}
      }
    } finally { activeReplacements.delete(operation); widget.ynxReplacing = false; }
  }
  if (failed) {
    const action = 'Review unsaved files';
    try {
      Promise.resolve(widget.ynxSearchMessages.error(failure?.message || 'The workspace replacement could not be completed.', ...(retained.length && dependencies.open ? [action] : [])))
        .then(choice => choice === action && retained.length && dependencies.open ? reviewRetainedModels(retained, dependencies) : undefined)
        .catch(error => { try { Promise.resolve(widget.ynxSearchMessages.error(error?.message || 'Could not review the original unsaved files. Search results and edits were retained.')).catch(() => {}); } catch {} });
    } catch {}
  }
}
function install() {
  const { inject } = require('@theia/core/shared/inversify');
  const { MonacoWorkspace } = require('@theia/monaco/lib/browser/monaco-workspace');
  const { MessageService } = require('@theia/core/lib/common/message-service');
  const TheiaURI = require('@theia/core/lib/common/uri').default;
  const defaultWordSeparators = require('@theia/editor/lib/common/editor-generated-preference-schema').editorGeneratedPreferenceProperties['editor.wordSeparators'].default;
  const { DraftRecoveryContribution } = require('./draft-recovery');
  const { SearchInWorkspaceResultTreeWidget: Widget, SearchInWorkspaceFileNode, SearchInWorkspaceResultLineNode } = require('@theia/search-in-workspace/lib/browser/search-in-workspace-result-tree-widget');
  const { ResourceTextEdit } = require('@theia/monaco-editor-core/esm/vs/editor/browser/services/bulkEditService');
  const { URI } = require('@theia/monaco-editor-core/esm/vs/base/common/uri');
  const { Range } = require('@theia/monaco-editor-core/esm/vs/editor/common/core/range');
  const { parseReplaceString } = require('@theia/monaco-editor-core/esm/vs/editor/contrib/find/browser/replacePattern');
  const marker = Symbol.for('ynx.search-replace-transaction.v1');
  if (Widget.prototype[marker]) return;
  inject(MonacoWorkspace)(Widget.prototype, 'ynxSearchWorkspace');
  inject(MessageService)(Widget.prototype, 'ynxSearchMessages');
  inject(DraftRecoveryContribution)(Widget.prototype, 'ynxSearchDraftRecovery');
  const original = Widget.prototype.replace, originalFindMatches = Widget.prototype.findMatches;
  Widget.prototype.findMatches = function (searchTerm, widget, searchOptions) {
    if (typeof widget.editor.document?.textEditorModel?.getValueInRange !== 'function') return originalFindMatches.call(this, searchTerm, widget, searchOptions);
    return findEditorMatches(widget.editor.document, searchTerm, searchOptions);
  };
  Widget.prototype.replace = function (node) {
    return replaceBatch(this, node, {
      original, isFile: SearchInWorkspaceFileNode.is, isLine: SearchInWorkspaceResultLineNode.is,
      uri: value => URI.parse(value),
      range: (row, end) => new Range(row.line, row.character, end.line + 1, end.character + 1),
      edit: (target, text, version) => new ResourceTextEdit(URI.parse(target.resource), { range: target.range, text }, version),
      findCurrentMatch: (document, range, query, options) => matchesCurrentSearch(document, range, query, options, defaultWordSeparators),
      expandReplacement: (document, range, query, options, replacement) => buildRegexReplacement(document, range, query, options, replacement, parseReplaceString, defaultWordSeparators),
      resolveMultilineMatch: (document, row, query, options) => resolveMultilineMatch(document, row, query, options, defaultWordSeparators),
      open: resource => this.editorManager.open(new TheiaURI(resource), { mode: 'reveal', preview: false }),
      backup: () => this.ynxSearchDraftRecovery.flush(),
    });
  };
  Object.defineProperty(Widget.prototype, marker, { value: true });
}
module.exports = { collectMatches, expectedMatch, findEditorMatches, matchesCurrentSearch, buildRegexReplacement, resolveMultilineMatch, replaceBatch, assertNoPendingSearchReplacements, install };
