// Preserve one ordinary cross-file text edit as one Monaco workspace undo
// element. Upstream Theia 1.76 applies each resource to a separate text stack.
const unconfirmedEventRelease = Symbol('unconfirmed workspace event release');
const { readProjectContext } = require('./bounded-project-context');
let workspaceBoundary;
function bindWorkspaceBoundary(workspace, context) {
  if (workspaceBoundary || typeof workspace?.onWorkspaceChanged !== 'function') throw Error('Workspace edit project observation is unavailable.');
  const state = { epoch: 0, disposed: false, workspace, context };
  const listener = workspace.onWorkspaceChanged(() => { state.epoch++; });
  if (!listener || typeof listener.dispose !== 'function') throw Error('Workspace edit project observation is unavailable.');
  workspaceBoundary = state;
  return () => { if (state.disposed) return; state.disposed = true; if (workspaceBoundary === state) workspaceBoundary = undefined; listener.dispose(); };
}
function captureWorkspaceBoundary() {
  const state = workspaceBoundary, epoch = state?.epoch;
  if (!state || state.disposed) throw Error('The original workspace cannot be verified. No files were changed.');
  return () => { if (state.disposed || workspaceBoundary !== state || state.epoch !== epoch) throw Error('The original workspace changed; the edit cannot continue.'); };
}
async function captureWorkspaceIdentity() {
  const state = workspaceBoundary, guard = captureWorkspaceBoundary();
  const signature = () => {
    const roots = state.workspace.tryGetRoots?.();
    if (!Array.isArray(roots)) throw Error('The original workspace identity is unavailable.');
    const values = roots.map(root => { const uri = root?.resource?.toString(); if (typeof uri !== 'string' || !uri) throw Error('The original workspace identity is unavailable.'); return uri; });
    const resource = state.workspace.workspace?.resource?.toString();
    if (resource !== undefined && (typeof resource !== 'string' || !resource)) throw Error('The original workspace identity is unavailable.');
    return { resource: resource ?? null, roots: values };
  };
  const before = signature(), context = state.context ? await readProjectContext(state.context) : undefined; guard();
  const after = signature(); if (JSON.stringify(before) !== JSON.stringify(after)) throw Error('The original workspace changed.');
  if (state.context && !['local', 'hosted', 'core'].includes(context?.mode)) throw Error('The original project identity is unavailable.');
  if (context?.mode === 'local') {
    if (typeof context.projectId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(context.projectId) || typeof context.workspaceUri !== 'string' || typeof context.workspace !== 'string' || !context.workspace || typeof context.platform !== 'string' || !context.platform) throw Error('The original project identity is unavailable.');
    const original = new URL(context.workspaceUri), selected = before.roots.length === 1 ? new URL(before.roots[0]) : undefined;
    const windowsKey = value => {
      let path = value.pathname.replace(/%[0-9a-f]{2}/gi, escape => escape.toUpperCase());
      path = path.replace(/^\/([A-Za-z])(?::|%3A)(?=\/|$)/i, (_match, drive) => '/' + drive.toLowerCase() + ':');
      if (path.length > 1) path = path.replace(/\/+$/, '');
      return value.host + '\0' + path;
    };
    if (original.protocol !== 'file:' || original.search || original.hash || !selected || selected.protocol !== 'file:' || selected.search || selected.hash ||
        (context.platform === 'win32' ? windowsKey(selected) !== windowsKey(original) : selected.href !== original.href)) throw Error('The original workspace changed.');
    return JSON.stringify({ workspace: before, mode: context.mode, projectId: context.projectId, projectPath: context.workspace, platform: context.platform, workspaceUri: original.href });
  }
  // Hosted paths alone cannot identify a backend across restarts. Old backends
  // without an instance identity cannot authorize workspace edits or replay.
  if (state.context && (typeof context?.instanceId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(context.instanceId))) throw Error('The original project identity is unavailable.');
  return JSON.stringify({ workspace: before, mode: context?.mode ?? 'unverified', instanceId: context?.instanceId, epoch: state.epoch });
}
function eventSetupFailure(error, failures) {
  const failure = new AggregateError([error,...failures], 'Workspace event setup and rollback failed.', {cause:error});
  failure[unconfirmedEventRelease] = true;
  return failure;
}
function deferModels(models, warn) {
  const opened=[];
  try {
    for (const model of models) {
      model._eventEmitter.beginDeferredEmit();opened.push(model._eventEmitter);
      model._onDidChangeDecorations.beginDeferredEmit();opened.push(model._onDidChangeDecorations);
    }
  } catch(error) {
    const failures=[];for(const emitter of opened.reverse())try{emitter.endDeferredEmit();}catch(failure){failures.push(failure);}
    if(failures.length)throw eventSetupFailure(error,failures);
    throw error;
  }
  let released=false;
  return () => {
    if(released)return [];released=true;
    const failures=[],report=message=>{try{warn(message);}catch{}};
    for (const model of models) {
      try { model._eventEmitter.endDeferredEmit(); } catch (error) { failures.push(error);report('Workspace text transaction completed, but a document listener failed: ' + error?.message); }
      try { model._onDidChangeDecorations.endDeferredEmit(); } catch (error) { failures.push(error);report('Workspace text transaction completed, but a decoration listener failed: ' + error?.message); }
    }
    return failures;
  };
}
function failAfterReleasing(releases,error) {
  const failures=[];for(const release of releases.reverse())try{const result=release();if(Array.isArray(result))failures.push(...result);}catch(failure){failures.push(failure);}
  if(failures.length)throw eventSetupFailure(error,failures);
  throw error;
}
function disposeReferences(references) {
  const failures=[];for(const reference of references)try{reference.dispose();}catch(error){failures.push(error);}
  return failures;
}
function retainReleaseFailure(transaction,failures,warn,prefix) {
  const all=Object.hasOwn(transaction,'releaseFailure')?[transaction.releaseFailure,...failures]:failures;
  transaction.releaseFailure=new AggregateError(all,'Workspace edit resource release is unconfirmed.');
  try { warn(`${prefix}: ${failures[0]?.message || String(failures[0])}`); } catch {}
}
const fencedEditors = new WeakSet();
function deferWorkspaceSnippetEvents(editor, controller, warn) {
  const releaseState = require('./workspace-snippet-notifications').deferSnippetNotifications(controller, warn);
  let releaseEditor;
  try { releaseEditor = deferEditorEvents(editor, warn); }
  catch (error) { try { releaseState(); } catch (failure) { throw eventSetupFailure(error,[failure]); } throw error; }
  let released = false;
  return () => { if (released) return; released = true; try { releaseState(); } finally { releaseEditor(); } };
}
function deferEditorEvents(editor, warn) {
  // CodeEditorWidget 1.108.201 emits cursor/scroll/update notifications while
  // the real snippet controller establishes its selections. Buffer only this
  // editor's native notifications until the workspace history is sealed.
  if (!editor?._onDidChangeCursorSelection || editor._onDidChangeCursorSelection.event !== editor.onDidChangeCursorSelection) throw Error('Review the retained editor notification contract before adopting a workspace snippet.');
  if (fencedEditors.has(editor)) throw Error('This editor already has a workspace notification fence.');
  const emitters = new Set(Object.entries(editor).filter(([name, value]) => /^_on(?:Did|BeginUpdate|EndUpdate)/.test(name) && typeof value?.fire === 'function').map(([, value]) => value));
  const queue = [], saved = [];
  for (const emitter of emitters) {
    const descriptor = Object.getOwnPropertyDescriptor(emitter, 'fire'), original = emitter.fire;
    let inherited = descriptor, parent = emitter;
    while (!inherited && (parent = Object.getPrototypeOf(parent))) inherited = Object.getOwnPropertyDescriptor(parent, 'fire');
    if (!inherited || !Object.prototype.hasOwnProperty.call(inherited, 'value') || !inherited.writable || !descriptor && !Object.isExtensible(emitter)) throw Error('The editor notification method cannot be safely fenced.');
    saved.push({ emitter, descriptor, original });
  }
  const restore = ({ emitter, descriptor }) => { if (descriptor) Object.defineProperty(emitter, 'fire', descriptor); else delete emitter.fire; };
  const installed = [];
  fencedEditors.add(editor);
  try {
    for (const entry of saved) {
      const { emitter, descriptor, original } = entry;
      Object.defineProperty(emitter, 'fire', { ...(descriptor || { configurable: true, writable: true, enumerable: false }), value: (...args) => queue.push({ emitter, original, args }) });
      installed.push(entry);
    }
  } catch (error) {
    try { for (const entry of installed.reverse()) restore(entry); } finally { fencedEditors.delete(editor); }
    throw error;
  }
  let released = false;
  return () => {
    if (released) return; released = true;
    try { for (const entry of saved) restore(entry); } finally { fencedEditors.delete(editor); }
    for (const { emitter, original, args } of queue) {
      try { original.apply(emitter, args); }
      catch (error) {
        const message = 'Workspace edit completed, but an editor listener failed: ' + (error?.message || String(error));
        const fallback = warningError => { try { console.error(message, error, warningError); } catch {} };
        try { Promise.resolve(warn(message)).catch(fallback); } catch (warningError) { fallback(warningError); }
      }
    }
  };
}
function copyFlags(value) { if (!value) return null; const copy = new value.constructor(); copy.elements = new Map(value.elements); return copy; }
function historyResources(service, resources) {
  const pending = [...resources], result = new Map();
  for (const resource of pending) {
    const key = service.getUriComparisonKey(resource);
    if (result.has(key)) continue;
    result.set(key, resource);
    for (const entry of service._editStacks.get(key)?._future || []) if (entry.actual?.[transactionMarker]) pending.push(...entry.actual.resources);
  }
  return [...result.values()];
}
function snapshotHistory(service, resources) {
  const stacks = new Map(), flags = new Map();
  for (const resource of resources) {
    const key = service.getUriComparisonKey(resource), stack = service._editStacks.get(key);
    stacks.set(key, stack ? { stack, past: stack._past.slice(), future: stack._future.slice(), versionId: stack.versionId } : undefined);
    if (stack) for (const element of [...stack._past, ...stack._future]) if (element.type === 1 && !flags.has(element)) flags.set(element, { removedResources: copyFlags(element.removedResources), invalidatedResources: copyFlags(element.invalidatedResources) });
  }
  return { stacks, flags };
}
function restoreHistory(service, snapshot) {
  for (const [key, saved] of snapshot.stacks) {
    if (!saved) service._editStacks.delete(key);
    else { Object.assign(saved.stack, { _past: saved.past, _future: saved.future, versionId: saved.versionId }); service._editStacks.set(key, saved.stack); }
  }
  for (const [element, flags] of snapshot.flags) Object.assign(element, flags);
}
function unchangedFenceTransition(service,snapshot,element,direction) {
  const affected=new Set(element.strResources),equal=(a,b)=>a.length===b.length&&a.every((value,index)=>value===b[index]);
  for(const key of affected)if(!snapshot.stacks.has(key))return false;
  const sameFlags=(actual,saved)=>{
    if(!actual || !saved) return !actual && !saved;
    if(actual.elements.size!==saved.elements.size)return false;
    for(const [key,value] of saved.elements)if(!actual.elements.has(key)||actual.elements.get(key)!==value)return false;
    return true;
  };
  for(const [entry,flags] of snapshot.flags)if(!sameFlags(entry.removedResources,flags.removedResources)||!sameFlags(entry.invalidatedResources,flags.invalidatedResources))return false;
  for(const [key,saved] of snapshot.stacks) {
    const stack=service._editStacks.get(key);
    if(!saved) { if(stack) return false; continue; }
    if(stack!==saved.stack || stack.locked) return false;
    if(!affected.has(key)) { if(stack.versionId!==saved.versionId || !equal(stack._past,saved.past) || !equal(stack._future,saved.future)) return false; continue; }
    const source=direction==='undo'?saved.past:saved.future;
    if(source.at(-1)!==element || stack.versionId!==saved.versionId+1) return false;
    const past=direction==='undo'?saved.past.slice(0,-1):[...saved.past,element],future=direction==='undo'?[...saved.future,element]:saved.future.slice(0,-1);
    if(!equal(stack._past,past)||!equal(stack._future,future)) return false;
  }
  return true;
}
const transactionMarker = Symbol.for('ynx.workspace-text-transaction.v1');
const installedMarker = Symbol.for('ynx.workspace-text-undo-service.v1');
let notification;
const sameRange = (a, b) => ['startLineNumber', 'startColumn', 'endLineNumber', 'endColumn'].every(key => a[key] === b[key]);
function state(model) { return { value: model.getValue(), eol: model.getEOL(), alternativeVersion: model.getAlternativeVersionId() }; }
async function readClosedDocument(fileService, resource, encoding) {
  // Use the same text decoding as FileResource/MonacoEditorModel, rather than
  // interpreting raw bytes as UTF-8. TextModel.getValue excludes its BOM.
  return (await fileService.read(resource, { encoding, acceptTextOnly: true })).value.replace(/^\uFEFF/, '');
}
function matches(model, expected) { return !model.isDisposed() && model.getAlternativeVersionId() === expected.alternativeVersion && model.getEOL() === expected.eol && model.getValue() === expected.value; }
function normalizedLength(text, eolLength) {
  let length = text.length;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 13) {
      const crlf = text.charCodeAt(i + 1) === 10;
      length += eolLength - (crlf ? 2 : 1);
      if (crlf) i++;
    } else if (code === 10) length += eolLength - 1;
  }
  return length;
}
function refuse(message, warn) { warn(message); return { returnValue: undefined }; }
function relocateResources(service, mappings) {
  const bySource = new Map(), destinations = new Set(), elements = new Set();
  for (const mapping of mappings) {
    const source = mapping.oldResource?.toString(), destination = mapping.newResource?.toString();
    if (!source || !destination || source === destination || bySource.has(source) || destinations.has(destination)) throw Error('Workspace resource relocation has duplicate or invalid identities.');
    if (mapping.model !== undefined && (mapping.model.isDisposed() || mapping.model.uri.toString() !== destination)) throw Error('Workspace resource relocation model URI does not match its destination.');
    if (service.getUriComparisonKey(mapping.oldResource) !== source || service.getUriComparisonKey(mapping.newResource) !== destination) throw Error('Workspace resource relocation cannot alias another undo history.');
    bySource.set(source, mapping); destinations.add(destination);
  }
  for (const stack of service._editStacks.values()) for (const wrapper of [...stack._past, ...stack._future]) if (wrapper.actual?.[transactionMarker]) elements.add(wrapper.actual);
  const changes = [], transactions = new Set();
  for (const element of elements) {
    const transaction = element[transactionMarker], resulting = new Set();
    for (const row of transaction.records) {
      const source = row.resource.toString(), mapping = bySource.get(source), destination = mapping?.newResource.toString() || source;
      if (resulting.has(destination) || !mapping && destinations.has(source)) throw Error('Workspace resource relocation collides with another captured resource.');
      resulting.add(destination);
      if (!mapping) continue;
      if (transaction.busy) throw Error('A workspace transaction is busy and cannot relocate resources.');
      if (!element.matchesResource(mapping.newResource) || ![...service.getElements(mapping.newResource).past, ...service.getElements(mapping.newResource).future].includes(element)) throw Error('Native workspace history must be rekeyed before relocating captured resources.');
      const child = element._editStackElementsArr.find(item => item.resource.toString() === destination);
      if (!child || mapping.model !== undefined && child.model !== mapping.model || mapping.model === undefined && child.model.uri && !child.model.isDisposed()) throw Error('Workspace resource relocation model does not match its native child binding.');
      changes.push({ row, resource: row.resource, model: row.model, nextResource: mapping.newResource, nextModel: mapping.model }); transactions.add(transaction);
    }
  }
  // Validation is complete. No buffers, native stacks or reference collections
  // are changed here; the coordinator owns their fenced migration and rollback.
  for (const change of changes) { change.row.resource = change.nextResource; change.row.model = change.nextModel; }
  let rolledBack = false;
  return {
    recordsChanged: changes.length, elementsChanged: transactions.size,
    rollback() {
      if (rolledBack) return;
      for (const transaction of transactions) if (transaction.busy) throw Error('A busy workspace transaction cannot roll back resource relocation.');
      for (const change of changes) if (change.row.resource !== change.nextResource || change.row.model !== change.nextModel) throw Error('Workspace resource relocation changed before rollback.');
      for (const change of changes) { change.row.resource = change.resource; change.row.model = change.model; }
      rolledBack = true;
    },
  };
}
function installUndoGuards(service, warn) {
  if (service[installedMarker]) return;
  for (const name of ['_undo', '_redo', '_onError', '_checkWorkspaceUndo', '_checkWorkspaceRedo', '_tryToSplitAndUndo', '_tryToSplitAndRedo']) {
    if (typeof service[name] !== 'function') throw Error('Review the retained Monaco workspace undo contract before installing YNX transactions.');
  }
  const originalError=service._onError;
  service._onError=function(error,element) {
    const transaction=element?.actual?.[transactionMarker], recovery=transaction?.fenceRecovery;
    let safe=false;try { safe=!!(recovery && Object.hasOwn(recovery,'error') && recovery.error===error && transaction.records.every(row=>row.model && matches(row.model,row[recovery.direction==='undo'?'after':'before'])) && unchangedFenceTransition(this,recovery.history,element,recovery.direction)); } catch {}
    if(safe) {
      restoreHistory(this,recovery.history);
      try { warn(`Cannot ${recovery.direction} the workspace edit: event setup failed. No files or undo history were changed.`); } catch {}
      return;
    }
    return originalError.call(this,error,element);
  };
  for (const direction of ['undo', 'redo']) {
    const entry = direction === 'undo' ? '_undo' : '_redo', original = service[entry];
    service[entry] = async function (resource, ...args) {
      const stack = this._editStacks.get(resource);
      const element = stack?.[direction === 'undo' ? 'getClosestPastElement' : 'getClosestFutureElement']()?.actual, transaction = element?.[transactionMarker];
      if (!transaction) return original.call(this, resource, ...args);
      if(Object.hasOwn(transaction,'releaseFailure')) { try { warn('Workspace edit resource or event release is unconfirmed. Existing files and history were retained.'); } catch {} return; }
      if (transaction.busy) { warn('This workspace edit is already being restored.'); return; }
      transaction.busy = true; let references = [];
      try {
        transaction.assertWorkspaceCurrent = transaction.captureWorkspaceCurrent?.();
        if (transaction.resolveWorkspaceIdentity) {
          const identity = await transaction.resolveWorkspaceIdentity(); transaction.assertWorkspaceCurrent?.();
          if (identity !== transaction.workspaceIdentity) throw Error('The original workspace changed.');
        }
        references = await transaction.acquire(direction);
        if (transaction.resolveWorkspaceIdentity) {
          const identity = await transaction.resolveWorkspaceIdentity(); transaction.assertWorkspaceCurrent?.();
          if (identity !== transaction.workspaceIdentity) throw Error('The original workspace changed.');
        }
        transaction.assertReady(direction);
        transaction.fenceRecovery={direction,history:snapshotHistory(this,historyResources(this,transaction.records.map(row=>row.resource)))};
        return await original.call(this, resource, ...args);
      } catch (error) { warn(`Cannot ${direction} the workspace edit: ${error.message} No files or undo history were changed.`); }
      finally {
        transaction.fenceRecovery=undefined;transaction.assertWorkspaceCurrent=undefined;const failures=disposeReferences(references);transaction.busy=false;
        if(failures.length) retainReleaseFailure(transaction,failures,warn,'Workspace edit reference release is unconfirmed');
      }
    };
    const check = direction === 'undo' ? '_checkWorkspaceUndo' : '_checkWorkspaceRedo', originalCheck = service[check];
    service[check] = function (resource, element, ...args) {
      const transaction = element.actual?.[transactionMarker];
      if (transaction) {
        try { transaction.assertReady(direction); }
        catch (error) { return refuse(`Cannot ${direction} the workspace edit: ${error.message} No files or undo history were changed.`, warn); }
      }
      return originalCheck.call(this, resource, element, ...args);
    };
    const split = direction === 'undo' ? '_tryToSplitAndUndo' : '_tryToSplitAndRedo', originalSplit = service[split];
    service[split] = function (resource, element, ...args) {
      if (element.actual?.[transactionMarker]) return refuse(`Cannot ${direction} the entire workspace edit safely. Preserve all files and undo later changes first. Undo history was preserved.`, warn);
      return originalSplit.call(this, resource, element, ...args);
    };
  }
  const push = service._pushElement;
  service._pushElement = function (element) {
    const abandoned = new Set();
    for (const key of element.strResources) for (const future of this._editStacks.get(key)?._future || []) if (future.actual?.[transactionMarker]) abandoned.add(future);
    const result = push.call(this, element);
    // New typing retires an owned workspace redo branch in every file, along
    // with newer redo entries that depend on replaying that branch first.
    for (const future of abandoned) for (const key of future.strResources) {
      const stack = this._editStacks.get(key), index = stack?._future.indexOf(future) ?? -1;
      if (index < 0) continue;
      for (const removed of stack._future.splice(0, index + 1)) if (removed.type === 1) removed.removeResource(stack.resourceLabel, key, 1);
      stack.versionId++;
    }
    return result;
  };
  Object.defineProperty(service, installedMarker, { value: true });
}
function assertSupported(edits, ResourceTextEdit, allowTextSnippets = false) {
  const resources = new Set();
  for (const edit of edits) for (const resource of [edit.resource, edit.oldResource, edit.newResource]) if (resource) resources.add(resource.toString());
  if (resources.size > 1 && edits.some(edit => !(edit instanceof ResourceTextEdit) || edit.textEdit.insertAsSnippet && !allowTextSnippets))
    throw Error('Atomic workspace undo for mixed file operations or cross-file snippets is not available yet. No files were changed.');
}
async function applyTextTransaction(workspace, edits, dependencies) {
  const { URI, Range, SingleModelEditStackElement, MultiModelEditStackElement, undoRedo, minimalEdits, selections, warn, readClosed } = dependencies;
  const assertWorkspaceCurrent = dependencies.assertWorkspaceCurrent || (() => {});
  const byResource = new Map();
  for (const edit of edits) { const key = edit.resource.toString(); if (!byResource.has(key)) byResource.set(key, []); byResource.get(key).push(edit); }
  if (byResource.size > 2048) throw Error('A workspace text edit exceeds 2048 resources. No files were changed.');
  const references = [], prepared = [], snippetPlans = []; let characters = 0, resultCharacters = 0, transactionForRelease, workspaceIdentity, applied=false, failed=false, originalFailure;
  try {
    assertWorkspaceCurrent();
    if (dependencies.resolveWorkspaceIdentity) { workspaceIdentity = await dependencies.resolveWorkspaceIdentity(); assertWorkspaceCurrent(); }
    // All model resolution and worker work precedes any stack or buffer edit.
    for (const [key, values] of byResource) {
      const reference = await workspace.textModelService.createModelReference(URI.parse(key)); references.push(reference); assertWorkspaceCurrent();
      const document = reference.object, model = document.textEditorModel, version = model.getVersionId(), before = state(model);
      if (values.some(edit => typeof edit.versionId === 'number' && edit.versionId !== version)) throw Error('A workspace edit target changed. Review the edits again.');
      if ((characters += before.value.length) > 8 * 1024 * 1024) throw Error('Workspace text edit models exceed 16 MiB of UTF-16 text. No files were changed.');
      const snippet = dependencies.prepareSnippet ? await dependencies.prepareSnippet(document, values) : undefined;
      if (snippet) snippetPlans.push(snippet);
      const minimal = snippet ? snippet.operations : await minimalEdits(model.uri, values.map(edit => workspace.transformSnippetStringToInsertText(edit)));
      assertWorkspaceCurrent();
      if (!Array.isArray(minimal)) throw Error('Workspace edit calculation is unavailable. No files were changed.');
      const operations = []; let eol;
      for (const edit of minimal) {
        if (typeof edit.eol === 'number') eol = edit.eol;
        if (Range.isEmpty(edit.range) && !edit.text) continue;
        if (edit.text != null && typeof edit.text !== 'string') throw Error('A workspace text edit contains invalid text. No files were changed.');
        const range = Range.lift(edit.range);
        if (!sameRange(range, model.validateRange(range))) throw Error('A workspace edit range is outside its document. No files were changed.');
        operations.push({ ...edit, forceMoveMarkers: false, range, text: edit.text });
      }
      if (!operations.length && eol === undefined) continue;
      if (eol !== undefined && eol !== 0 && eol !== 1) throw Error('A workspace edit line-ending choice is invalid. No files were changed.');
      const ordered = operations.slice().sort((a, b) => a.range.startLineNumber - b.range.startLineNumber || a.range.startColumn - b.range.startColumn);
      for (let index = 1; index < ordered.length; index++) {
        const previous = ordered[index - 1].range, next = ordered[index].range;
        if (previous.endLineNumber > next.startLineNumber || previous.endLineNumber === next.startLineNumber && previous.endColumn > next.startColumn) throw Error('Workspace edit ranges overlap. No files were changed.');
      }
      const finalEolLength = eol === undefined ? model.getEOL().length : eol === 0 ? 1 : 2;
      let resultingSize = before.value.length + (finalEolLength - model.getEOL().length) * (model.getLineCount() - 1);
      for (const operation of operations) resultingSize += normalizedLength(operation.text || '', finalEolLength) - normalizedLength(model.getValueInRange(operation.range), finalEolLength);
      if ((resultCharacters += resultingSize) > 8 * 1024 * 1024) throw Error('Workspace text edit results exceed 16 MiB of UTF-16 text. No files were changed.');
      prepared.push({ document, model, version, before, initialUndoRedoSnapshot: model.getInitialUndoRedoSnapshot(), operations, eol, encoding: document.getEncoding?.(), cursor: selections(document), snippet });
    }
    if (!prepared.length) return { totalEdits: 0, totalFiles: 0 };
    if (dependencies.resolveWorkspaceIdentity) {
      const identity = await dependencies.resolveWorkspaceIdentity(); assertWorkspaceCurrent();
      if (identity !== workspaceIdentity) throw Error('The original workspace changed.');
    }
    for (const row of prepared) {
      assertWorkspaceCurrent();
      if (row.model.getVersionId() !== row.version || !matches(row.model, row.before)) throw Error('A workspace edit target changed during preparation. No files were changed.');
      row.snippet?.validateBeforeCommit();
    }
    // No mutation until all resources are prepared. Content events are held
    // across every model, including both forward edit and undo/redo.
    for (const row of prepared) if (!row.model._eventEmitter?.beginDeferredEmit || !row.model._onDidChangeDecorations?.beginDeferredEmit) throw Error('Review the retained model event transaction contract.');
    // Prepare a typing boundary without closing the prior element yet: a
    // failed commit must preserve its original data and append state.
    const priorTyping = new Map();
    for (const row of prepared) {
      const prior = undoRedo.getElements(row.model.uri).past.at(-1);
      if (prior instanceof SingleModelEditStackElement && typeof prior._data.serialize === 'function') priorTyping.set(prior, prior._data.serialize());
    }
    const children = prepared.map(row => new SingleModelEditStackElement('Workspace edit', 'ynx.workspaceTextEdit', row.model, row.cursor));
    const element = new MultiModelEditStackElement('Workspace edit', 'ynx.workspaceTextEdit', children);
    // Our workspace operation cannot be downgraded to a per-file undo.
    element.split = undefined;
    const records = prepared.map(row => ({ resource: row.model.uri, model: row.model, encoding: row.encoding, before: row.before, after: undefined }));
    const snippetHandles = [];
    const transaction = {
      busy: false,
      records, captureWorkspaceCurrent: dependencies.captureWorkspaceCurrent, resolveWorkspaceIdentity: dependencies.resolveWorkspaceIdentity, workspaceIdentity,
      async acquire(direction) {
        const acquired = [], models = [];
        try {
          for (const row of records) {
            this.assertWorkspaceCurrent?.();
            if (!row.model || row.model.isDisposed()) {
              const expected = direction === 'undo' ? row.after : row.before;
              if (!readClosed || await readClosed(row.resource, row.encoding) !== expected.value) throw Error('A closed affected file changed or is unavailable.');
              this.assertWorkspaceCurrent?.();
            }
            const reference = await workspace.textModelService.createModelReference(row.resource); acquired.push(reference);
            this.assertWorkspaceCurrent?.();
            const model = reference.object.textEditorModel;
            if (model.uri.toString() !== row.resource.toString()) throw Error('A workspace edit resource changed identity.');
            models.push(model);
          }
          this.assertWorkspaceCurrent?.();for (const model of models) element.setModel(model);
          return acquired;
        } catch (error) {
          const failures=disposeReferences(acquired);
          if(failures.length) { this.releaseFailure=new AggregateError(failures,'Workspace edit reference release is unconfirmed.');throw new AggregateError([error,...failures],'Workspace edit preparation and reference release failed.',{cause:error}); }
          throw error;
        }
      },
      assertReady(direction) {
        this.assertWorkspaceCurrent?.();
        const side = direction === 'undo' ? 'past' : 'future', expected = direction === 'undo' ? 'after' : 'before';
        for (const row of records) {
          if (undoRedo.getElements(row.resource)[side].at(-1) !== element) throw Error('Another affected file has later edits or a changed undo history.');
          if (!row.model || !matches(row.model, row[expected])) throw Error('An affected file changed or is unavailable.');
        }
      },
    };
    transactionForRelease=transaction;
    const setModel = element.setModel.bind(element);
    element.setModel = model => { setModel(model); const key = model.uri?.toString() || model.toString(), row = records.find(item => item.resource.toString() === key); if (row) row.model = model.uri ? model : undefined; };
    Object.defineProperty(element, transactionMarker, { value: transaction });
    installUndoGuards(undoRedo, warn);
    for (const direction of ['undo', 'redo']) {
      const original = element[direction].bind(element);
      element[direction] = () => {
        // Native workspace verification has admitted the complete operation by
        // the time its element runs. A blocked Undo keeps the live snippet.
        const releaseEditors = [];let publish;
        try {
          try { for (const row of prepared) if (row.snippet) releaseEditors.push(row.snippet.deferEvents()); }
          catch (error) { failAfterReleasing(releaseEditors,error); }
          try { publish = deferModels(records.map(row => row.model), warn); }
          catch(error) { failAfterReleasing(releaseEditors,error); }
        } catch(error) { if(error?.[unconfirmedEventRelease]) retainReleaseFailure(transaction,[error],warn,'Workspace event setup failed and release is unconfirmed');if(transaction.fenceRecovery)transaction.fenceRecovery.error=error;throw error; }
        let completed=false,failed=false,originalFailure;
        try {
          if (direction === 'undo') for (const handle of snippetHandles) handle.onUndoDecision(true);
          const result=original();completed=true;return result;
        } catch(error) { failed=true;originalFailure=error;throw error; }
        finally {
          const failures=[];try{failures.push(...publish());}catch(error){failures.push(error);}for(const release of releaseEditors)try{release();}catch(error){failures.push(error);}
          if(failures.length) {
            if(completed) retainReleaseFailure(transaction,failures,warn,`Workspace ${direction} was applied, but event release is unconfirmed`);
            else if(failed) throw new AggregateError([originalFailure,...failures],`Workspace ${direction} and event release failed.`,{cause:originalFailure});
            else throw new AggregateError(failures,`Workspace ${direction} event release is unconfirmed.`);
          }
        }
      };
    }
    const editorEvents = [];
    try { for (const row of prepared) if (row.snippet) editorEvents.push(row.snippet.deferEvents()); }
    catch (error) { failAfterReleasing(editorEvents,error); }
    let restoreEvents;try { restoreEvents = deferModels(prepared.map(row => row.model), warn); }
    catch(error) { failAfterReleasing(editorEvents,error); }
    let history;
    try { history = snapshotHistory(undoRedo, historyResources(undoRedo, records.map(row => row.resource))); }
    catch(error) { failAfterReleasing([...editorEvents,restoreEvents],error); }
    let mutationFailed=false,mutationFailure;
    try {
      for (let index = 0; index < prepared.length; index++) {
        assertWorkspaceCurrent();
        const row = prepared[index], inverse = row.operations.length ? row.model.applyEdits(row.operations, true) : [];
        row.inverse = inverse;
        if (row.eol !== undefined) row.model.setEOL(row.eol);
      }
      // Install native snippet presentation only after all documents contain
      // the batch result. Cursor listeners must never see half-applied text.
      for (let index = 0; index < prepared.length; index++) {
        assertWorkspaceCurrent();
        const row = prepared[index], inverse = row.inverse;
        if (row.snippet) {
          const handle = row.snippet.adopt(inverse);
          snippetHandles.push(handle);
          row.afterCursor = selections(row.document);
        }
        const changes = inverse.map((operation, order) => ({ change: operation.textChange, order })).sort((a, b) => a.change.oldPosition - b.change.oldPosition || a.order - b.order).map(row => row.change);
        children[index].append(row.model, changes, row.model.getEOL() === '\n' ? 0 : 1, row.model.getAlternativeVersionId(), row.afterCursor || row.cursor);
      }
      element.close();
      for (const row of records) row.after = state(row.model);
      for (const row of prepared) {
        if (row.model.getInitialUndoRedoSnapshot() === null) row.model._overwriteInitialUndoRedoSnapshot(undoRedo.createSnapshot(row.model.uri));
      }
      assertWorkspaceCurrent(); undoRedo.pushElement(element, dependencies.undoRedoGroup, dependencies.undoRedoSource); assertWorkspaceCurrent();
      for (const [prior, closedData] of priorTyping) prior._data = closedData;
      applied=true;
    } catch (error) {
      mutationFailed=true;mutationFailure=error;
      try {
        for (const handle of snippetHandles) handle.cancel();
        for (const row of prepared) {
          if (row.model.getValue() !== row.before.value) (dependencies.rollbackEdits || ((model, edits) => model.applyEdits(edits)))(row.model, [{ range: row.model.getFullModelRange(), text: row.before.value }]);
          if (row.model.getEOL() !== row.before.eol) row.model.setEOL(row.before.eol === '\n' ? 0 : 1);
          row.model._overwriteAlternativeVersionId(row.before.alternativeVersion);
          row.model._overwriteInitialUndoRedoSnapshot(row.initialUndoRedoSnapshot);
        }
        restoreHistory(undoRedo, history);
      } catch(rollbackError) { mutationFailure=new AggregateError([error,rollbackError],'Workspace edit and rollback failed.',{cause:error});throw mutationFailure; }
      throw error;
    } finally {
      const failures=[];try{failures.push(...restoreEvents());}catch(error){failures.push(error);}for(const release of editorEvents)try{release();}catch(error){failures.push(error);}
      if(failures.length) {
        if(applied) retainReleaseFailure(transaction,failures,warn,'Workspace edit was applied, but event release is unconfirmed');
        else if(mutationFailed) throw new AggregateError([mutationFailure,...failures],'Workspace edit and event release failed.',{cause:mutationFailure});
        else throw new AggregateError(failures,'Workspace edit event release is unconfirmed.');
      }
    }
    return { totalEdits: prepared.reduce((count, row) => count + row.operations.length, 0), totalFiles: prepared.length };
  } catch(error) { failed=true;originalFailure=error;throw error; }
  finally {
    const failures=[...disposeReferences(snippetPlans),...disposeReferences(references)];
    if(failures.length) {
      if(applied && transactionForRelease) {
        retainReleaseFailure(transactionForRelease,failures,warn,'Workspace edit was applied, but reference release is unconfirmed');
      } else if(failed) throw new AggregateError([originalFailure,...failures],'Workspace edit preparation and resource release failed.',{cause:originalFailure});
      else throw new AggregateError(failures,'Workspace edit resource release is unconfirmed.');
    }
  }
}
function install() {
  const { MonacoWorkspace } = require('@theia/monaco/lib/browser/monaco-workspace');
  if (MonacoWorkspace.prototype[transactionMarker]) return;
  const { StandaloneServices } = require('@theia/monaco-editor-core/esm/vs/editor/standalone/browser/standaloneServices');
  const { IUndoRedoService } = require('@theia/monaco-editor-core/esm/vs/platform/undoRedo/common/undoRedo');
  const { IEditorWorkerService } = require('@theia/monaco-editor-core/esm/vs/editor/common/services/editorWorker');
  const { URI } = require('@theia/monaco-editor-core/esm/vs/base/common/uri');
  const { Range } = require('@theia/monaco-editor-core/esm/vs/editor/common/core/range');
  const { SingleModelEditStackElement, MultiModelEditStackElement } = require('@theia/monaco-editor-core/esm/vs/editor/common/model/editStack');
  const { ResourceTextEdit } = require('@theia/monaco-editor-core/esm/vs/editor/browser/services/bulkEditService');
  const { Selection } = require('@theia/monaco-editor-core/esm/vs/editor/common/core/selection');
  const { SnippetSession } = require('@theia/monaco-editor-core/esm/vs/editor/contrib/snippet/browser/snippetSession');
  const { SnippetController2 } = require('@theia/monaco-editor-core/esm/vs/editor/contrib/snippet/browser/snippetController2');
  const { SnippetParser } = require('@theia/monaco-editor-core/esm/vs/editor/contrib/snippet/browser/snippetParser');
  const { IClipboardService } = require('@theia/monaco-editor-core/esm/vs/platform/clipboard/common/clipboardService');
  const { prepareWorkspaceSnippet, adoptWorkspaceSnippet } = require('./workspace-snippet-session');
  const monacoVersion = require('@theia/monaco-editor-core/package.json').version;
  const { TextModel } = require('@theia/monaco-editor-core/esm/vs/editor/common/model/textModel');
  const TheiaURI = require('@theia/core/lib/common/uri').default;
  const { MonacoEditor } = require('@theia/monaco/lib/browser/monaco-editor');
  const originalBulk = MonacoWorkspace.prototype.applyBulkEdit, originalText = MonacoWorkspace.prototype.performTextEdits;
  if (typeof originalBulk !== 'function' || typeof originalText !== 'function') throw Error('Review the Theia workspace edit contract before installing YNX transactions.');
  function dependencies(workspace) {
    const undoRedo = StandaloneServices.get(IUndoRedoService);
    return { URI, Range, SingleModelEditStackElement, MultiModelEditStackElement, undoRedo, assertWorkspaceCurrent: captureWorkspaceBoundary(), captureWorkspaceCurrent: captureWorkspaceBoundary, resolveWorkspaceIdentity: captureWorkspaceIdentity,
      readClosed: (resource, encoding) => readClosedDocument(workspace.fileService, TheiaURI.fromComponents(resource), encoding),
      rollbackEdits: (model, edits) => TextModel.prototype.applyEdits.call(model, edits),
      minimalEdits: (uri, values) => StandaloneServices.get(IEditorWorkerService).computeMoreMinimalEdits(uri, values),
      selections: document => MonacoEditor.findByDocument(workspace.editorManager, document)[0]?.getControl().getSelections() || [],
      async prepareSnippet(document, values) {
        if (!values.some(edit => edit.textEdit.insertAsSnippet)) return;
        const editor = MonacoEditor.getActive(workspace.editorManager)?.getControl();
        // Match the retained workspace contract: only the active document owns
        // an interactive snippet session. Background snippets are insert text.
        if (!editor || editor.getModel() !== document.textEditorModel) return;
        const controller = SnippetController2.get(editor);
        if (!controller?._languageConfigurationService) throw Error('The active snippet controller is unavailable. No files were changed.');
        const clipboardText = values.some(edit => edit.textEdit.insertAsSnippet && /\$\{?CLIPBOARD\b/.test(edit.textEdit.text)) ? await StandaloneServices.get(IClipboardService).readText() : undefined;
        const plan = prepareWorkspaceSnippet({ editor, edits: values.map(edit => edit.textEdit),
          dependencies: { monacoVersion, SnippetSession, SnippetController2, SnippetParser, Range, Selection },
          languageConfigurationService: controller._languageConfigurationService, clipboardText });
        return { operations: plan.operations, validateBeforeCommit: () => plan.validateBeforeCommit(), dispose: () => plan.dispose(),
          deferEvents: () => editor.getModel() === document.textEditorModel ? deferWorkspaceSnippetEvents(editor, controller, message => notification ? notification(message) : undoRedo._notificationService.warn(message)) : () => {},
          adopt: inverseEdits => adoptWorkspaceSnippet({ plan, editor, controller, inverseEdits }) };
      },
      warn: message => notification ? notification(message) : undoRedo._notificationService.warn(message),
    };
  }
  MonacoWorkspace.prototype.applyBulkEdit = async function (edits, options) {
    assertSupported(edits, ResourceTextEdit, true);
    if (!edits.some(edit => edit instanceof ResourceTextEdit && edit.textEdit.insertAsSnippet) || !edits.every(edit => edit instanceof ResourceTextEdit)) return originalBulk.call(this, edits, options);
    // Upstream partitions active snippets away from ordinary edits. Keep the
    // complete text batch together, including ordinary edits in that document.
    try {
      const result = await applyTextTransaction(this, edits, dependencies(this));
      if (options?.respectAutoSaveConfig && this.editorPreferences.get('files.refactoring.autoSave') === true) await this.saveAll(new Set(edits.map(edit => edit.resource.toString())));
      return { ariaSummary: this.getAriaSummary(result.totalEdits, result.totalFiles), isApplied: true };
    } catch (error) {
      this.logger.error('Failed to apply Resource edits:', error);
      return { ariaSummary: `Error applying Resource edits: ${error.toString()}`, isApplied: false };
    }
  };
  MonacoWorkspace.prototype.performTextEdits = function (edits) {
    if (new Set(edits.map(edit => edit.resource.toString())).size < 2) return originalText.call(this, edits);
    return applyTextTransaction(this, edits, dependencies(this));
  };
  Object.defineProperty(MonacoWorkspace.prototype, transactionMarker, { value: true });
}
module.exports = { install, bindWorkspaceBoundary, captureWorkspaceBoundary, captureWorkspaceIdentity, setNotification: notify => { notification = notify; }, applyTextTransaction, assertSupported, readClosedDocument, relocateResources, deferEditorEvents, deferWorkspaceSnippetEvents };
