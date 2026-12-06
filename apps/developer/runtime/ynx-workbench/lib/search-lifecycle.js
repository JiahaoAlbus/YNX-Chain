'use strict';
// The retained search widget awaits progress and backend startup. A newer
// query can retire the old one during either wait; only the original owner
// may publish results, finish the tree or cancel its backend search.
const ownerKey = Symbol('ynx.search.owner');
const workspaceObserverKey = Symbol('ynx.search.workspaceObserver');
const workspaceRefreshKey = Symbol('ynx.search.workspaceRefresh');
const installed = new WeakSet();
const literalLabels = new WeakSet();
function installLiteralFileLabels(labelPrototype, treePrototype, URI, windows = false) {
  if (windows || literalLabels.has(labelPrototype)) return;
  if (typeof labelPrototype?.getName !== 'function' || typeof treePrototype?.filenameAndPath !== 'function') throw Error('Review the workspace search label contract.');
  const rawFilePath = value => {
    if (typeof value !== 'string') return;
    try {
      const uri = new URI(value), path = uri.codeUri?.path;
      if (uri.scheme === 'file' && !uri.authority && typeof path === 'string' && path.startsWith('/') && path.includes('\\') && !/^\/[a-z]:\//i.test(path)) return path;
    } catch {}
  };
  const getName = labelPrototype.getName, filenameAndPath = treePrototype.filenameAndPath;
  labelPrototype.getName = function(node) {
    const raw = rawFilePath(node?.fileUri);
    return raw === undefined ? getName.call(this, node) : raw.slice(raw.lastIndexOf('/') + 1);
  };
  treePrototype.filenameAndPath = function(root, file) {
    const result = filenameAndPath.call(this, root, file), raw = rawFilePath(file);
    if (raw === undefined) return result;
    let rootUri; try { rootUri = new URI(root); } catch { return result; }
    if (rootUri.scheme !== 'file' || rootUri.authority || typeof rootUri.codeUri?.path !== 'string') return result;
    const base = rootUri.codeUri.path.replace(/\/$/, '') || '/', parent = raw.slice(0, raw.lastIndexOf('/')) || '/';
    if (parent === base) return { ...result, name: raw.slice(raw.lastIndexOf('/') + 1), path: '' };
    const prefix = base === '/' ? '/' : base + '/';
    if (!parent.startsWith(prefix)) return result;
    return { ...result, name: raw.slice(raw.lastIndexOf('/') + 1), path: parent.slice(prefix.length) };
  };
  literalLabels.add(labelPrototype);
}
// Open editor paths are filenames, not user-supplied glob patterns. An empty
// glob alternative prevents trailing whitespace from being trimmed.
function literalGlob(path) {
  // Character classes avoid treating the escape character as a Windows path
  // separator. Literal backslashes can only occur in Unix filenames.
  const literals = { '*': '[*]', '?': '[?]', '[': '[[]', ']': '[]]', '{': '[{]', '}': '[}]', '\\': '\\\\' };
  const escaped = path.replace(/[\\*?\[\]{}]/g, value => literals[value]);
  return /\s$/u.test(escaped) ? escaped + '{,}' : escaped;
}
function install(prototype, CancellationTokenSource) {
  if (!prototype) {
    prototype = require('@theia/search-in-workspace/lib/browser/search-in-workspace-result-tree-widget').SearchInWorkspaceResultTreeWidget.prototype;
    CancellationTokenSource = require('@theia/core/lib/common/cancellation').CancellationTokenSource;
    const label = require('@theia/search-in-workspace/lib/browser/search-in-workspace-label-provider').SearchInWorkspaceLabelProvider.prototype;
    installLiteralFileLabels(label, prototype, require('@theia/core/lib/common/uri').default, require('@theia/core/lib/common/os').isWindows);
  }
  if (installed.has(prototype)) return;
  if (typeof prototype.search !== 'function' || !CancellationTokenSource) throw Error('Review the workspace search lifecycle contract.');
  const getFileNodes = prototype.getFileNodesByUri;
  if (typeof getFileNodes === 'function') prototype.getFileNodesByUri = function(uri) {
    if (uri.scheme === 'file') return getFileNodes.call(this, uri);
    // Virtual editor URIs must retain their scheme, authority and query.
    // Converting them to file: can remove an unrelated disk result.
    const id = uri.toString(), nodes = [];
    for (const root of this.resultTree.values()) for (const node of root.children || [])
      if (node.fileUri === id) nodes.push(node);
    return nodes;
  };
  if (typeof prototype.findMatches === 'function') prototype.findMatches = function(searchTerm, widget, searchOptions) {
    const document = widget.editor.document;
    if (!document.findMatches) return [];
    const results = document.findMatches({ searchString: searchTerm, isRegex: !!searchOptions.useRegExp,
      matchCase: !!searchOptions.matchCase, matchWholeWord: !!searchOptions.matchWholeWord,
      limitResultCount: searchOptions.maxResults });
    return results.map(result => {
      const exact = typeof result.matches?.[0] === 'string' ? result.matches[0] : undefined;
      const start = result.range.start, end = result.range.end;
      const lines = [];
      for (let line = start.line; line <= end.line; line++) lines.push(document.getLineContent(line));
      return { line: start.line, character: start.character, length: exact === undefined ? searchTerm.length : exact.length,
        lineText: lines.join('\n'), ...(exact === undefined ? {} : { __ynxOriginalMatch: exact }) };
    });
  };
  const findEnd = prototype.findEndCharacterPosition;
  if (typeof findEnd === 'function') prototype.findEndCharacterPosition = function(node) {
    const match = node?.__ynxOriginalMatch;
    if (typeof match === 'string' && match.length === node.length && Number.isSafeInteger(node.line) && node.line > 0 && Number.isSafeInteger(node.character) && node.character > 0) {
      const lines = match.split(/\r\n|\r|\n/);
      return { line: node.line + lines.length - 2, character: lines.length === 1 ? node.character - 1 + match.length : lines[lines.length - 1].length };
    }
    return findEnd.call(this, node);
  };
  const createDecorations = prototype.createEditorDecorations;
  if (typeof createDecorations === 'function' && typeof findEnd === 'function') prototype.createEditorDecorations = function(node) {
    const decorations = createDecorations.call(this, node), children = node?.children;
    if (!Array.isArray(decorations) || !Array.isArray(children) || decorations.length !== children.length) return decorations;
    return decorations.map((decoration, index) => {
      const child = children[index];
      if (typeof child?.__ynxOriginalMatch !== 'string' || child.__ynxOriginalMatch.length !== child.length || !Number.isSafeInteger(child.line) || child.line < 1 || !Number.isSafeInteger(child.character) || child.character < 1) return decoration;
      return { ...decoration, range: { ...decoration.range, end: this.findEndCharacterPosition(child) } };
    });
  };
  const renderResultLine = prototype.renderResultLineNode;
  if (typeof renderResultLine === 'function') prototype.renderResultLineNode = function(node) {
    const preview = node?.lineText;
    // The result retains its absolute editor column for navigation. Only the
    // truncated preview uses its own relative column when rendering text.
    if (preview && typeof preview === 'object' && Number.isSafeInteger(preview.character) && preview.character > 0)
      return renderResultLine.call(this, { ...node, character: preview.character });
    return renderResultLine.call(this, node);
  };
  const searchActiveEditor = prototype.searchActiveEditor;
  if (typeof searchActiveEditor === 'function') prototype.searchActiveEditor = function(editor, term, options) {
    // The upstream incremental refresh replaces one file without accounting
    // for matches in the other files. Recalculate the shared budget whenever
    // a limited search changes, using the same cancellation and result path.
    if (Number.isSafeInteger(options?.maxResults) && options.maxResults > 0) return this.search(term, options);
    const document = editor?.editor?.document;
    const incomplete = document && (editor.editor.uri?.scheme !== 'file' || document.dirty !== false) &&
      typeof document.findMatches !== 'function' &&
      (typeof this.shouldApplySearch !== 'function' || this.shouldApplySearch(editor, options));
    const result = searchActiveEditor.call(this, editor, term, options);
    if (incomplete) {
      try { Promise.resolve(this.ynxSearchMessages?.warn('Some open files could not be searched. Save them and search again, or open them in a text editor.')).catch(() => {}); } catch {}
    }
    return result;
  };
  prototype.search = async function(searchTerm, searchOptions) {
    if (!this[workspaceObserverKey] && typeof this.workspaceService?.onWorkspaceChanged === 'function') {
      const observer = this.workspaceService.onWorkspaceChanged(() => {
        this[ownerKey] = undefined;
        this.cancelIndicator?.cancel();
        this.cancelIndicator = undefined;
        this.resultTree.clear();
        this.forceVisibleRootNode = false;
        this.refreshModelChildren();
        this.changeEmitter.fire(this.resultTree);
        // Roots have already changed when this event fires. Preserve the
        // user's query while binding a fresh search to the new workspace.
        if (this[workspaceRefreshKey] && this.searchTerm && this.workspaceService.opened && this.isDisposed !== true) {
          const pending = this.search(this.searchTerm, this.searchOptions), owner = this[ownerKey];
          void pending.catch(() => {
            if (this[ownerKey] !== owner || this.isDisposed === true) return;
            try { Promise.resolve(this.ynxSearchMessages?.error('Workspace search failed. Check the project and try again.')).catch(() => {}); } catch {}
          });
        }
      });
      this[workspaceObserverKey] = observer;
      this.toDispose?.push(observer);
    }
    const owner = {}; const previous = this.cancelIndicator; this[ownerKey] = owner;
    if (previous) previous.cancel();
    this.cancelIndicator = undefined;
    this.searchTerm = searchTerm; this.searchOptions = searchOptions;
    this[workspaceRefreshKey] = searchTerm !== '';
    const options = { ...searchOptions, exclude: this.getExcludeGlobs(searchOptions.exclude, !searchOptions.includeIgnored) };
    this.resultTree.clear(); this.forceVisibleRootNode = false;
    if (searchTerm === '') { this.refreshModelChildren(); return; }
    const indicator = new CancellationTokenSource(), token = indicator.token;
    this.cancelIndicator = indicator;
    let progress, searchId, idKnown = false, backendDone = false, cancelledBackend = false, completed = false, refreshTimer, warnedUnsearchable = false;
    const early = [];
    const current = () => this[ownerKey] === owner && this.isDisposed !== true && !token.isCancellationRequested;
    const cancelProgress = () => { try { Promise.resolve(progress?.cancel()).catch(() => {}); } catch {} };
    const cancelBackend = () => {
      if (!idKnown || backendDone || cancelledBackend || typeof searchId !== 'number') return;
      cancelledBackend = true;
      try { Promise.resolve(this.searchService.cancel(searchId)).catch(() => {}); } catch { /* Do not retry an uncertain cancellation. */ }
    };
    token.onCancellationRequested(() => {
      clearTimeout(refreshTimer);
      early.length = 0;
      cancelProgress(); cancelBackend();
      if (this[ownerKey] === owner) {
        if (!completed) this[workspaceRefreshKey] = false;
        this.cancelIndicator = undefined; this.changeEmitter.fire(this.resultTree);
      }
    });
    const finish = () => {
      if (!current() || completed) return;
      completed = true; backendDone = true; clearTimeout(refreshTimer);
      indicator.cancel();
      if (this[ownerKey] !== owner || this.isDisposed === true) return;
      this.sortResultTree(); this.refreshModelChildren();
    };
    const reportFailure = error => {
      const message = error === 'Invalid search regular expression.' ? 'Invalid search regular expression. Check the expression and try again.' : 'Workspace search failed. Check the project and try again.';
      try { Promise.resolve(this.ynxSearchMessages?.error(message)).catch(() => {}); } catch {}
    };
    const warnUnsearchable = () => {
      if (warnedUnsearchable || !current()) return;
      warnedUnsearchable = true;
      try { Promise.resolve(this.ynxSearchMessages?.warn('Some open files could not be searched. Save them and search again, or open them in a text editor.')).catch(() => {}); } catch {}
    };
    const onResult = (id, result) => {
      if (!current() || completed) return;
      if (!idKnown) { early.push([id, result]); return; }
      if (id !== searchId) return;
      if (typeof result?.fileUri === 'string' && this.editorManager.all.some(editor => {
        const document = editor.editor?.document;
        return editor.editor?.uri?.toString() === result.fileUri && document && document.dirty !== false && typeof document.findMatches !== 'function';
      })) { warnUnsearchable(); return; }
      this.appendToResultTree(result); clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => { if (current() && !completed) this.refreshModelChildren(); }, 100);
    };
    const earlyDone = [];
    try {
      progress = await this.progressService.showProgress({ text: `search: ${searchTerm}`, options: { location: 'search' } });
      if (!current()) { cancelProgress(); return; }
      const open = this.searchInOpenEditors(searchTerm, options);
      if (!current()) return;
      const unsearchable = this.editorManager.all.some(editor => {
        const document = editor.editor?.document;
        return document && (editor.editor.uri?.scheme !== 'file' || document.dirty !== false) && typeof document.findMatches !== 'function' &&
          (typeof this.shouldApplySearch !== 'function' || this.shouldApplySearch(editor, options));
      });
      if (unsearchable) warnUnsearchable();
      const limited = Number.isSafeInteger(options.maxResults) && options.maxResults > 0;
      let remaining = limited ? options.maxResults : undefined;
      const matches = limited ? [] : open.matches;
      const seen = new Set();
      if (limited) for (const match of open.matches) {
        if (!Array.isArray(match.matches)) throw Error('The open-editor search result is invalid.');
        if (!remaining) break;
        const selected = [];
        for (const hit of match.matches) {
          if (!remaining) break;
          // Theia uses this identity to merge the same result from split
          // editor views. Only visible, distinct results consume the budget.
          const key = typeof match.fileUri === 'string'
            ? JSON.stringify([match.root, `${match.fileUri}-${hit.line}-${hit.character}-${hit.length}`]) : undefined;
          if (key !== undefined && seen.has(key)) continue;
          if (key !== undefined) seen.add(key);
          selected.push(hit); remaining--;
        }
        if (selected.length) matches.push({ ...match, matches: selected });
      }
      this.forceVisibleRootNode = matches.some(match => match.root === this.defaultRootName) && this.workspaceService.opened;
      for (const match of matches) { if (!current()) return; this.appendToResultTree(match); }
      if (!current()) return;
      // A zero remainder is not a backend limit: ripgrep treats it as
      // unlimited. Finish with the retained editor matches instead.
      if (limited && remaining === 0) { finish(); return; }
      this.editorManager.all.forEach(editor => {
        const uri = editor.editor.uri;
        // Only a file editor represents the disk file searched by ripgrep.
        // Virtual editors may share its path while containing different text.
        if (uri.scheme !== 'file') return;
        const document = editor.editor.document;
        // A clean document without an in-memory search implementation cannot
        // provide editor hits, so leave its file to the backend. Unknown or
        // dirty documents stay excluded to avoid showing stale disk content.
        if (document && document.dirty === false && typeof document.findMatches !== 'function') return;
        const raw = uri.codeUri?.path;
        // Theia Path normalizes a literal backslash to a separator even on
        // Unix. The underlying file URI retains that filename byte.
        const path = literalGlob(typeof raw === 'string' && raw.includes('\\') ? raw : uri.path.toString());
        options.exclude = options.exclude ? options.exclude.concat(path) : [path];
      });
      if (limited) options.maxResults = remaining;
      if (!current()) return;
      searchId = await this.searchService.search(searchTerm, {
        onResult,
        onDone: (id, error) => { if (!idKnown) earlyDone.push([id, error]); else if (id === searchId && current()) { finish(); if (error && this[ownerKey] === owner) reportFailure(error); } },
      }, options);
      idKnown = true;
      if (!current()) { cancelBackend(); return; }
      for (const [id, result] of early) onResult(id, result);
      const done = earlyDone.find(([id]) => id === searchId);
      if (done) { finish(); if (done[1] && this[ownerKey] === owner) reportFailure(done[1]); }
    } catch (error) {
      if (current()) {
        finish();
        reportFailure();
      }
    }
  };
  installed.add(prototype);
}
module.exports = { install, installLiteralFileLabels };
