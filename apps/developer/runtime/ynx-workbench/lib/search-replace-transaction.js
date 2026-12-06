// Route multi-file search replacements through the same workspace history as
// extension edits. Saving remains a separate operation; a save error must not
// discard the search results or pretend that all files reached disk.
const activeReplacements = new Set(), retainedModels = new Map();
function captureReleaseWitness(document, reference, modelKey, modelService) {
  try {
    const models = modelService?._models;
    if (!models || typeof models.get !== 'function' || typeof models.toKey !== 'function' || models.get(modelKey) !== document) return;
    const key = models.toKey(modelKey), references = models.references?.get(key);
    if (!Array.isArray(references?.disposables) || !references.disposables.includes(reference)) return;
    return { models, key, references, reference };
  } catch { return; }
}
function inspectSearchModelReleases() {
  let resolved = 0, unresolved = 0;
  for (const record of [...retainedModels.values()]) {
    try {
      const witness = record.witness, refs = witness?.references;
      if (!record.releaseDispatched || !record.releaseError || record.additionalReleaseErrors?.length || record.additionalPending ||
          record.document.dirty !== false || !witness || record.modelService?._models !== witness.models ||
          !Array.isArray(refs?.disposables) || refs.disposables.includes(witness.reference)) { unresolved++; continue; }
      const current = witness.models.get(record.modelKey), currentRefs = witness.models.references.get(witness.key);
      const otherReferences = current === record.document && currentRefs === refs && refs.disposables.length > 0 && !refs.disposed;
      const modelRetired = current !== record.document && currentRefs !== refs && refs.disposables.length === 0 && refs.disposed;
      if (!otherReferences && !modelRetired) { unresolved++; continue; }
      record.listener?.dispose(); retainedModels.delete(record.document); resolved++;
    } catch { unresolved++; }
  }
  return { resolved, unresolved };
}
function releaseModelReference(document, reference, modelKey, modelService) {
  reference.dispose();
  // The retained Theia ReferenceCollection logs exceptions from its final
  // model disposal instead of throwing them through reference.dispose().
  // A zero-reference collection still holding the model is not a receipt.
  const models = modelService?._models;
  if (models && typeof models.get === 'function' && typeof models.toKey === 'function' && models.get(modelKey) === document) {
    const refs = models.references?.get(models.toKey(modelKey));
    if (!refs || !Array.isArray(refs.disposables) || refs.disposed || refs.disposables.includes(reference))
      throw Error('Original search model release was not confirmed.');
  }
}
function releaseCleanModel(record) {
  if (record.document.dirty !== false || record.releaseDispatched || record.additionalPending) return;
  // A throwing disposal may already have released the reference. Keep its
  // outcome unknown instead of dispatching that same release a second time.
  record.releaseDispatched = true;
  record.witness = captureReleaseWitness(record.document, record.reference, record.modelKey, record.modelService);
  try {
    releaseModelReference(record.document, record.reference, record.modelKey, record.modelService);
  } catch (error) { record.releaseError = error; return; }
  if (record.additionalReleaseErrors?.length) return;
  retainedModels.delete(record.document);
  try { record.listener?.dispose(); } catch {}
}
function retainDirtyModel(reference, resource, modelKey, modelService) {
  const document = reference.object, prior = retainedModels.get(document);
  if (prior) {
    prior.additionalPending = (prior.additionalPending || 0) + 1;
    try { releaseModelReference(document, reference, modelKey, modelService); }
    catch (error) { (prior.additionalReleaseErrors ||= []).push(error); }
    finally { prior.additionalPending--; releaseCleanModel(prior); }
    return prior;
  }
  const record = { document, reference, resource, modelKey, modelService }; retainedModels.set(document, record);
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
    const opening = record.opening;
    try { opened = await opening || opened; } catch (error) { failures.push(error); }
    finally { if (record.opening === opening) record.opening = undefined; }
  }
  if (opened && dependencies.backup) try { await dependencies.backup(); } catch (error) { failures.push(error); }
  if (failures.length) throw new AggregateError(failures, 'Some unsaved files or their draft backups could not be confirmed. Search results and edits were retained.');
}
function assertNoPendingSearchReplacements() {
  for (const record of [...retainedModels.values()]) releaseCleanModel(record);
  if (activeReplacements.size || retainedModels.size) throw Error('Search replacement has unsaved or unconfirmed files. Open them from the search results and save or revert before closing.');
}
function collectMatches(nodes, isFile, isLine) {
  const rows = [], seen = new Set();
  const visit = node => {
    if (isLine(node)) { if (!seen.has(node)) { seen.add(node); rows.push(node); } }
    else if (isFile(node) || Array.isArray(node?.children)) for (const child of node.children || []) visit(child);
  };
  for (const node of nodes) visit(node);
  return rows;
}
function expectedMatch(row) {
  if (typeof row.__ynxOriginalMatch === 'string' && row.__ynxOriginalMatch.length === row.length) return row.__ynxOriginalMatch;
  const preview = typeof row.lineText === 'string' ? { text: row.lineText, character: row.character } : row.lineText;
  return preview.text.slice(preview.character - 1, preview.character - 1 + row.length);
}
function isCurrentSearchRow(widget, row) {
  const file = row.parent, root = file?.parent;
  return !!root && widget.resultTree.get(root.folderUri) === root && !!root.children?.includes(file) && !!file.children?.includes(row);
}
function searchRowSnapshot(row) {
  return [row.fileUri, row.line, row.character, row.length, typeof row.lineText === 'string' ? row.lineText : row.lineText?.text,
    typeof row.lineText === 'string' ? undefined : row.lineText?.character, row.__ynxOriginalMatch];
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
    return { line: start.line, character: start.character, length: text.length, lineText: lines.join('\n'), __ynxOriginalMatch: text };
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
  const original = expectedMatch(row), preview = original.replace(/\r\n/g, '\n');
  if (row.length !== actual.length && row.length !== normalized.length || !normalized.startsWith(preview)) return undefined;
  // A trimmed preview normally cannot prove the omitted text. Admit only a
  // suffix fixed by the original query; never rely on a fresh match alone.
  if (original.length < row.length) {
    if (options.matchWholeWord) return undefined;
    if (options.useRegExp) {
      // A literal consuming expression (optionally preceded by a simple
      // lookbehind) proves its omitted suffix. Under case-insensitive search,
      // only a whitespace suffix is invariant across possible matches.
      const literal = /^(?:\(\?<=[^()\\]*\))?([^\\.^$*+?()[\]{}|]*)$/u.exec(query)?.[1];
      const suffix = literal?.slice(preview.length);
      if (literal === undefined || literal.length !== normalized.length || suffix !== normalized.slice(preview.length) ||
          (!options.matchCase && !/^[ \t\r\n]*$/.test(suffix))) return undefined;
    } else if (normalized !== query.replace(/\r\n/g, '\n')) return undefined;
  }
  return range;
}
function resolveTarget(target, document, query, options, dependencies) {
  const model = document.textEditorModel;
  if (options?.multiline) {
    target.range = dependencies.resolveMultilineMatch?.(document, target.row, query, options);
    if (!target.range) throw Error('A search match changed. Refresh the search before replacing.');
    return;
  }
  const actual = model.getValueInRange(target.range);
  const contextual = options?.useRegExp === true || options?.matchWholeWord === true;
  const currentMatch = contextual && dependencies.findCurrentMatch?.(document, target.range, query, options);
  if (contextual && !currentMatch) throw Error('A search match changed. Refresh the search before replacing.');
  const exactLiteral = options?.useRegExp === false && options?.matchWholeWord !== true &&
    target.expected.length < target.length && typeof query === 'string' && actual === query && actual.length === target.length && actual.startsWith(target.expected);
  if (actual !== target.expected && !exactLiteral) throw Error('A search match changed. Refresh the search before replacing.');
}
async function createReplacementPreview(widget, node, dependencies) {
  const rows = collectMatches([node], dependencies.isFile, dependencies.isLine), snapshots = rows.map(searchRowSnapshot);
  const query = widget.searchTerm, replacement = widget._replaceTerm, options = JSON.stringify(widget.searchOptions ?? null), searchOptions = JSON.parse(options);
  const assertCurrent = () => {
    const current = collectMatches([node], dependencies.isFile, dependencies.isLine);
    if (query !== widget.searchTerm || replacement !== widget._replaceTerm || options !== JSON.stringify(widget.searchOptions ?? null) ||
        current.length !== rows.length || current.some((row, index) => row !== rows[index]) ||
        !rows.every((row, index) => isCurrentSearchRow(widget, row) && sameSearchRow(row, snapshots[index])))
      throw Error('Search or replacement changed. Review the results again.');
  };
  if (!rows.length || rows.some(row => row.fileUri !== node.fileUri)) throw Error('Search results are unavailable. Search again.');
  const targets = rows.map(row => ({ row, resource: row.fileUri, expected: expectedMatch(row), length: row.length,
    range: searchOptions?.multiline ? undefined : dependencies.range(row, widget.findEndCharacterPosition(row)) }));
  assertCurrent();
  const ref = await widget.ynxSearchWorkspace.textModelService.createModelReference(dependencies.uri(node.fileUri));
  try {
    assertCurrent();
    const document = ref.object, model = document.textEditorModel, version = model.getVersionId();
    const changes = targets.map(target => {
      resolveTarget(target, document, query, searchOptions, dependencies);
      const text = searchOptions?.useRegExp ? dependencies.expandReplacement(document, target.range, query, searchOptions, replacement) : replacement;
      const valid = model.validateRange(target.range);
      if (!['startLineNumber', 'startColumn', 'endLineNumber', 'endColumn'].every(key => valid[key] === target.range[key]))
        throw Error('A search match changed. Refresh the search before previewing.');
      return { start: model.getOffsetAt({ lineNumber: target.range.startLineNumber, column: target.range.startColumn }),
        end: model.getOffsetAt({ lineNumber: target.range.endLineNumber, column: target.range.endColumn }), text: text.replace(/\r\n|\r|\n/g, model.getEOL()) };
    }).sort((a, b) => a.start - b.start || a.end - b.end);
    for (let i = 1; i < changes.length; i++) if (changes[i].start < changes[i-1].end || changes[i].start === changes[i-1].start)
      throw Error('Overlapping search matches cannot be previewed safely.');
    const original = model.getValue(), pieces = []; let cursor = 0;
    for (const change of changes) { pieces.push(original.slice(cursor, change.start), change.text); cursor = change.end; }
    pieces.push(original.slice(cursor)); const content = pieces.join('');
    if (model.getVersionId() !== version) throw Error('A search document changed. Refresh the search before previewing.');
    assertCurrent();
    return dependencies.asPreview(node.fileUri, content);
  } finally { ref.dispose(); }
}
async function openSearchResult(widget, original, args) {
  try { return await original.apply(widget, args); }
  catch (error) {
    if (!args[1]) throw error;
    try { Promise.resolve(widget.ynxSearchMessages.error(error?.message || 'Search preview could not be opened.')).catch(() => {}); } catch {}
    return undefined;
  }
}
async function replaceBatch(widget, node, dependencies) {
  if (widget.ynxReplacing) return;
  const selection = Array.isArray(node), nodes = selection ? node : node ? [node] : Array.from(widget.resultTree.values());
  const rows = collectMatches(nodes, dependencies.isFile, dependencies.isLine);
  if (!rows.length) return selection ? undefined : dependencies.original.call(widget, node);
  const explicitRow = !selection && !!node && dependencies.isLine(node), explicitFile = !selection && !!node && dependencies.isFile(node), explicitEditor = explicitRow || explicitFile;
  widget.ynxReplacing = true;
  const operation = {}; activeReplacements.add(operation);
  const replacement = widget._replaceTerm, query = widget.searchTerm;
  const references = [], retained = [], releaseRecords = []; let dispatched = false, failed = false, failure;
  try {
    const options = JSON.stringify(widget.searchOptions ?? null), searchOptions = JSON.parse(options);
    const snapshots = rows.map(searchRowSnapshot);
    const assertSearchCurrent = () => {
      const current = collectMatches(selection ? nodes : node ? [node] : Array.from(widget.resultTree.values()), dependencies.isFile, dependencies.isLine);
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
        const modelUri = dependencies.uri(target.resource), modelKey = modelUri.toString();
        const ref = await widget.ynxSearchWorkspace.textModelService.createModelReference(modelUri);
        references.push({ ref, resource: target.resource, modelKey }); documents.set(target.resource, ref.object); models.set(target.resource, ref.object.textEditorModel);
        if (explicitEditor && opened?.editor?.document !== ref.object) throw Error('The original search editor changed. Review the results again.');
        versions.set(target.resource, ref.object.textEditorModel.getVersionId());
      }
      resolveTarget(target, documents.get(target.resource), query, searchOptions, dependencies);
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
    if (selection) {
      // Other matches in a selected file can move when only part of that file
      // was replaced. Recompute the search rather than shifting stale nodes.
      if (widget.searchTerm === query && widget._replaceTerm === replacement && JSON.stringify(widget.searchOptions ?? null) === options &&
          rows.every((row, index) => isCurrentSearchRow(widget, row) && sameSearchRow(row, snapshots[index]))) {
        try { await widget.search(query, searchOptions); }
        catch (error) { throw Error('Replacement was saved, but search results could not be refreshed. Search again.', { cause: error }); }
      }
      return;
    }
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
      for (const { ref, resource, modelKey } of references.reverse()) {
        if (dispatched && ref.object.dirty !== false) { const record = retainDirtyModel(ref, resource, modelKey, widget.ynxSearchWorkspace.textModelService); if (record) retained.push(record); }
        else {
          const witness = captureReleaseWitness(ref.object, ref, modelKey, widget.ynxSearchWorkspace.textModelService);
          try { releaseModelReference(ref.object, ref, modelKey, widget.ynxSearchWorkspace.textModelService); }
          catch (error) {
            // Even a clean model may still be retained if disposal threw after
            // dispatch. Preserve that unknown outcome and never release twice.
            const previous = retainedModels.get(ref.object);
            if (previous) (previous.additionalReleaseErrors ||= []).push(error);
            else retainedModels.set(ref.object, { document: ref.object, reference: ref, resource, modelKey,
              modelService: widget.ynxSearchWorkspace.textModelService, releaseDispatched: true, releaseError: error, witness });
            releaseRecords.push(retainedModels.get(ref.object));
            const message = 'Search model release is unconfirmed. Check the saved files before closing.';
            failure = failed ? new AggregateError([failure, error], message, { cause: failure }) : new Error(message, { cause: error });
            failed = true;
          }
        }
      }
    } finally { activeReplacements.delete(operation); widget.ynxReplacing = false; }
  }
  if (failed) {
    const action = 'Review unsaved files';
    const inspect = 'Check release status';
    const review = () => reviewRetainedModels(retained, dependencies).catch(error => {
      // Keep the original models and let the user explicitly retry opening or
      // backing them up. Never dispatch the replacement a second time.
      if (!retained.some(record => retainedModels.get(record.document) === record && record.document.dirty !== false)) return;
      try { Promise.resolve(widget.ynxSearchMessages.error(error?.message || 'Could not review the original unsaved files. Search results and edits were retained.', action))
        .then(choice => choice === action ? review() : undefined).catch(() => {}); } catch {}
    });
    try {
      Promise.resolve(widget.ynxSearchMessages.error(failure?.message || 'The workspace replacement could not be completed.', ...(retained.length && dependencies.open ? [action] : []), ...(releaseRecords.length ? [inspect] : [])))
        .then(choice => {
          if (choice === action && retained.length && dependencies.open) return review();
          if (choice === inspect && releaseRecords.length) return reportSearchModelReleases(widget.ynxSearchMessages);
        })
        .catch(error => { try { Promise.resolve(widget.ynxSearchMessages.error(error?.message || 'Could not review the original unsaved files. Search results and edits were retained.')).catch(() => {}); } catch {} });
    } catch {}
  }
}
function reportSearchModelReleases(messages) {
  const result = inspectSearchModelReleases();
  const text = result.unresolved ? 'Some search model releases remain unconfirmed or have unsaved edits. Check the original files before closing.' :
    result.resolved ? 'Search model release confirmed. No release was repeated.' : 'No unconfirmed search model releases remain.';
  try { return Promise.resolve((result.unresolved ? messages.warn : messages.info)?.call(messages, text)).catch(() => {}); } catch { return Promise.resolve(); }
}
function install() {
  const { inject } = require('@theia/core/shared/inversify');
  const { SelectableTreeNode } = require('@theia/core/lib/browser');
  const { MonacoWorkspace } = require('@theia/monaco/lib/browser/monaco-workspace');
  const { MessageService } = require('@theia/core/lib/common/message-service');
  const { MEMORY_TEXT } = require('@theia/core/lib/common');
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
  const original = Widget.prototype.replace, originalFindMatches = Widget.prototype.findMatches, originalDoOpen = Widget.prototype.doOpen;
  Widget.prototype.findMatches = function (searchTerm, widget, searchOptions) {
    if (typeof widget.editor.document?.textEditorModel?.getValueInRange !== 'function') return originalFindMatches.call(this, searchTerm, widget, searchOptions);
    return findEditorMatches(widget.editor.document, searchTerm, searchOptions);
  };
  const dependenciesFor = widget => ({
      original, isFile: SearchInWorkspaceFileNode.is, isLine: SearchInWorkspaceResultLineNode.is,
      uri: value => URI.parse(value),
      range: (row, end) => new Range(row.line, row.character, end.line + 1, end.character + 1),
      edit: (target, text, version) => new ResourceTextEdit(URI.parse(target.resource), { range: target.range, text }, version),
      findCurrentMatch: (document, range, query, options) => matchesCurrentSearch(document, range, query, options, defaultWordSeparators),
      expandReplacement: (document, range, query, options, replacement) => buildRegexReplacement(document, range, query, options, replacement, parseReplaceString, defaultWordSeparators),
      resolveMultilineMatch: (document, row, query, options) => resolveMultilineMatch(document, row, query, options, defaultWordSeparators),
      open: resource => widget.editorManager.open(new TheiaURI(resource), { mode: 'reveal', preview: false }),
      backup: () => widget.ynxSearchDraftRecovery.flush(),
      asPreview: (resource, content) => new TheiaURI(resource).withScheme('file').withScheme(MEMORY_TEXT).withQuery(content),
    });
  Widget.prototype.replace = function (node) {
    return replaceBatch(this, node, dependenciesFor(this));
  };
  Widget.prototype.doReplace = function (node, event) {
    const selected = SelectableTreeNode.isSelected(node) ? this.selectionService.selection : [node];
    event.stopPropagation();
    const operation = selected.length > 1 ? replaceBatch(this, selected, dependenciesFor(this)) : this.replace(selected[0] ?? node);
    return Promise.resolve(operation).catch(error => {
      try { Promise.resolve(this.ynxSearchMessages.error(error?.message || 'The workspace replacement could not be completed.')).catch(() => {}); } catch {}
    });
  };
  Widget.prototype.createReplacePreview = function (node) {
    return createReplacementPreview(this, node, dependenciesFor(this));
  };
  Widget.prototype.doOpen = function (...args) { return openSearchResult(this, originalDoOpen, args); };
  Object.defineProperty(Widget.prototype, marker, { value: true });
}
module.exports = { collectMatches, expectedMatch, findEditorMatches, matchesCurrentSearch, buildRegexReplacement, resolveMultilineMatch, createReplacementPreview, openSearchResult, replaceBatch, assertNoPendingSearchReplacements, inspectSearchModelReleases, reportSearchModelReleases, install };
