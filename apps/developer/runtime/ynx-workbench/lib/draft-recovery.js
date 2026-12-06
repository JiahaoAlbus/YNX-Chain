const URI = require('@theia/core/lib/common/uri').default;
const { generateUuid } = require('@theia/core/lib/common/uuid');
const { FileOperationError } = require('@theia/filesystem/lib/common/files');
const { isRetryableError, isConflictError } = require('./draft-recovery-rpc');

class DraftRecoveryContribution {
  constructor(editors, service, messages, state) {
    Object.assign(this, { editors, service, messages, state }); this.tracked = new Map(); this.serial = Promise.resolve(); this.warned = new Set(); this.warningOwners = new Map(); this.errors = new Map(); this.prewriteErrors = new Set(); this.cleanRemovals = new Map(); this.detachedCheckpoints = new Map(); this.snapshots = new Map(); this.openConflictCopies = new Map(); this.separateCaptures = new WeakMap(); this.separateMonitors = new WeakMap(); this.separateDocuments = new WeakMap(); this.separateCopies = new Map(); this.knownGeneration = undefined; this.changeGeneration = 0;
  }
  clearWarning(uri) { this.warned.delete(uri); this.warningOwners.delete(uri); }
  advanceGeneration(receipt) {
    const generation=receipt?.generation;
    if(!Number.isSafeInteger(generation) || generation<1) return;
    if(this.knownGeneration!==undefined && generation===this.knownGeneration+1) for(const snapshot of this.snapshots.values()) if(snapshot.generation===this.knownGeneration) snapshot.generation=generation;
    this.knownGeneration=generation;
  }
  confirmSave(receipt, expected = null) {
    if (!receipt || receipt.status !== 'saved' || !Number.isSafeInteger(receipt.generation) || receipt.generation < 1 ||
        expected !== null && (!Number.isSafeInteger(expected?.generation) || receipt.generation !== expected.generation + 1))
      throw Error('The original draft write acknowledgement is unavailable. Existing drafts were kept.');
    return receipt;
  }
  confirmRemoval(receipt, expected) {
    if (receipt?.status === 'unchanged' && expected === null) return receipt;
    if (expected === null || !receipt || receipt.status !== 'saved' || !Number.isSafeInteger(receipt.generation) || receipt.generation < 1 ||
        expected !== null && (!Number.isSafeInteger(expected?.generation) || receipt.generation !== expected.generation + 1))
      throw Error('The original draft removal acknowledgement is unavailable. Existing drafts were kept.');
    return receipt;
  }
  remember(entry,receipt,expected = null) { this.confirmSave(receipt,expected); this.advanceGeneration(receipt); this.snapshots.set(entry.uri,{entry:{...entry},generation:receipt.generation}); }
  // Preserve a new recovery copy before opening it. A failed receipt is not
  // retried: the copy may already be present in the original draft store.
  createRecoveryCopy(text, name, projectId, verifyProject) {
    if (typeof text !== 'string' || typeof name !== 'string') return Promise.reject(Error('Invalid recovery copy.'));
    if (verifyProject !== undefined && typeof verifyProject !== 'function') return Promise.reject(Error('Invalid recovery project binding.'));
    let uri;
    for (let attempt = 0; attempt < 16; attempt++) {
      const candidate = URI.fromComponents({ scheme: 'untitled', path: `Recovered-${generateUuid()}-${name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100) || 'file'}` });
      if (!this.tracked.has(candidate.toString()) && !this.snapshots.has(candidate.toString())) { uri = candidate; break; }
    }
    if (!uri) return Promise.reject(Error('A unique recovery copy could not be allocated.'));
    const entry = { uri: uri.toString(), text, baseHash: null };
    const task = this.serial.then(async () => {
      await this.whenRestored();
      if (verifyProject) await verifyProject();
      let receipt;
      try {
        receipt = projectId === undefined ? await this.service.upsertSnapshot(entry, null) : await this.service.upsertProjectRecoveryCopy(entry, projectId);
        if (!receipt || receipt.status !== 'saved' || !Number.isSafeInteger(receipt.generation) || receipt.generation < 1) throw Error('The original recovery copy acknowledgement is unavailable.');
      }
      catch (error) { if (!isRetryableError(error) && !isConflictError(error)) this.errors.set(entry.uri, error); throw error; }
      this.remember(entry, receipt);
      if (verifyProject) await verifyProject();
      const widget = await this.editors.open(uri, { mode: 'reveal', preview: false });
      if (verifyProject) await verifyProject();
      if (widget.editor.document.dirty) throw Error('The recovery copy is already open with unsaved changes.');
      widget.editor.document.applySnapshot({ value: text });
      return entry.uri;
    });
    this.serial = task.then(() => undefined, () => undefined);
    return task;
  }
  onStart() {
    this.editors.onCreated(widget => this.track(widget));
    for (const widget of this.editors.all) this.track(widget);
    this.restoration = this.state.reachedState('ready').then(() => this.restore());
    this.restoration.catch(error => this.warning('restore', error));
  }
  retryRestoration() {
    if (this.retryingRestoration) return this.retryingRestoration;
    if (!this.retryableUnavailable || !this.restoration) return Promise.reject(Error('Original draft recovery cannot be retried safely.'));
    const previous=this.restoration;
    const attempt=previous.then(status=>{
      if(status!=='unavailable' || !this.retryableUnavailable)throw Error('Original draft recovery cannot be retried safely.');
      this.retryableUnavailable=false;return this.restore();
    });
    this.restoration=attempt;this.retryingRestoration=attempt;
    void attempt.then(status=>{
      if(status==='ready') {
        for(const [uri,record] of this.tracked)if(record.document.dirty){clearTimeout(record.timer);record.timer=undefined;this.checkpoint(uri,record);}
        // Wait for work already queued against the original restoration to
        // settle before reconsidering each still-open independent model.
        const prior=this.serial;
        void prior.then(()=>{
          // A closed dirty model can have been blocked before its first write
          // by the unavailable restoration. Retry only matching captures with
          // a confirmed prewrite failure; unknown writes and conflicts stay.
          for(const [uri,entries] of this.detachedCheckpoints) {
            const captured=[...entries];
            if(!captured.length||!this.prewriteErrors.has(uri)||captured.some(entry=>entry.state!=='retry'||entry.monitor||isConflictError(entry.error)||entry.text!==captured[0].text))continue;
            const current=this.tracked.get(uri);
            if(current) {
              try { if(current.document.dirty || current.document.getText()!==captured[0].text)continue; }
              catch { continue; }
            }
            this.checkpointDetached(uri,captured[captured.length-1]);
          }
          for(const monitor of this.separateCopies.values()) {
            if(!monitor.live || this.errors.has(monitor.uri) && !isRetryableError(this.errors.get(monitor.uri)) && !this.prewriteErrors.has(monitor.uri))continue;
            if(!monitor.document.dirty) {
              if(monitor.confirmed)this.retireSeparate(monitor);
              else if(this.errors.has(monitor.uri))this.enqueue(monitor.uri,async()=>{});
              continue;
            }
            if(monitor.confirmed?.version===monitor.document.version && this.snapshots.get(monitor.uri)?.entry.text===monitor.confirmed.text)continue;
            clearTimeout(monitor.timer);this.checkpointSeparate(monitor);
          }
        });
      }
    }).catch(error=>this.warning('restore',error));
    void attempt.finally(()=>{if(this.retryingRestoration===attempt)this.retryingRestoration=undefined;}).catch(()=>{});
    return attempt;
  }
  warning(uri, error) {
    if (this.warned.has(uri)) return;
    this.warned.add(uri);
    const owner = {}; this.warningOwners.set(uri,owner);
    const notShown = () => { if (this.warningOwners.get(uri) === owner) this.clearWarning(uri); };
    const detail = typeof error?.message === 'string' && error.message ? error.message : 'Automatic draft backup could not be completed.';
    const record = this.tracked.get(uri), conflict = isConflictError(error) && record?.document.dirty;
    const monitor=this.separateCopies.get(uri),separateRetry=isRetryableError(error) && monitor?.live && (monitor.document.dirty || !!monitor.confirmed);
    const detached = [...(this.detachedCheckpoints.get(uri) || [])];
    const detachedRetry = !record && detached.length && detached.every(entry => entry.state === 'retry' && entry.text === detached[0].text);
    const retry = isRetryableError(error) && (record?.document.dirty || detachedRetry);
    const action = conflict ? 'Open recovery copy' : separateRetry && !monitor.document.dirty ? 'Retry draft cleanup' : retry || separateRetry ? 'Retry draft backup' : undefined;
    try {
      const guidance = detachedRetry ? 'The closed draft remains in memory until its backup is confirmed.' : 'Save your changes before closing this window.';
      Promise.resolve(this.messages.warn(`${detail} ${guidance}`, ...(action ? [action] : [])))
        .then(choice => {
          if (this.warningOwners.get(uri) !== owner || choice !== action || !action) return;
          if (conflict) {
            if (this.tracked.get(uri) !== record || this.errors.get(uri) !== error) return;
            return this.recoverOpenConflict(uri);
          }
          // A notification may outlive the editor. An unknown write or a
          // different editor must never inherit its permission to retry.
          const currentError = this.errors.get(uri);
          if (!isRetryableError(currentError)) return;
          if (monitor) {
            if (this.separateCopies.get(uri)!==monitor || !monitor.live || currentError!==error) return;
            if(action==='Retry draft backup' && !monitor.document.dirty || action==='Retry draft cleanup' && (monitor.document.dirty || !monitor.confirmed))return;
            this.clearWarning(uri);clearTimeout(monitor.timer);
            if(action==='Retry draft backup')this.checkpointSeparate(monitor);else this.retireSeparate(monitor);
            return;
          }
          if (record && this.tracked.get(uri) === record) {
            if (currentError !== error || !record.document.dirty) return;
            this.clearWarning(uri); this.checkpoint(uri, record);
          } else {
            const current = [...(this.detachedCheckpoints.get(uri) || [])];
            if (this.tracked.has(uri) || !current.length || current.some(entry => entry.state !== 'retry' || entry.text !== current[0].text)) return;
            if (record ? current.some(entry => entry.record !== record) : currentError !== error || current.length !== detached.length || current.some((entry,index) => entry !== detached[index])) return;
            this.clearWarning(uri); this.checkpointDetached(uri, current[current.length - 1]);
          }
        }, notShown)
        .catch(error => { try { Promise.resolve(this.messages.error?.(`Could not complete the requested draft action. ${error?.message || 'Keep the original editor open.'}`)).catch(()=>{}); } catch {} });
    } catch { notShown(); }
  }
  recoverOpenConflict(uri) {
    if (this.openConflictCopies.has(uri)) return this.openConflictCopies.get(uri);
    const record=this.tracked.get(uri);
    if (!record?.document.dirty || !isConflictError(this.errors.get(uri)) || !this.prewriteErrors.has(uri)) return Promise.reject(Error('The original draft conflict is no longer current.'));
    let text;try { text=record.document.getText(); } catch(error) { return Promise.reject(error); }
    const entry={record,text,state:'retry',error:this.errors.get(uri),hasError:true},entries=this.detachedCheckpoints.get(uri)||new Set();
    entries.add(entry);this.detachedCheckpoints.set(uri,entries);this.recoverDetachedConflicts(uri,[entry]);
    const task=this.serial.then(()=>{
      if(entry.state!=='done')throw entry.error || Error('The recovery copy could not be confirmed.');
      try { Promise.resolve(this.messages.info?.('A recovery copy was backed up. The original editor remains open with your current changes.')).catch(()=>{}); } catch {}
    });
    this.openConflictCopies.set(uri,task);void task.finally(()=>{if(this.openConflictCopies.get(uri)===task)this.openConflictCopies.delete(uri);}).catch(()=>{});
    return task;
  }
  enqueue(uri, task, isPrewriteFailure = () => false) {
    let executed = false, restorationBlocked = false;
    this.serial = this.serial.then(async () => {
      // No background checkpoint may replace an original snapshot until the
      // initial restoration has finished reconciling every original draft.
      if (this.restoration) try { await this.whenRestored(); } catch (error) { restorationBlocked=!!this.retryableUnavailable;throw error; }
      // A failed mutating request may already have persisted. Its original
      // result must be reconciled before any later write or removal for this
      // URI; another queued callback cannot turn UNKNOWN into success.
      if (this.errors.has(uri) && !isRetryableError(this.errors.get(uri)) && !this.prewriteErrors.has(uri)) throw this.errors.get(uri);
      executed = true;
      return task();
    }).then(() => { this.errors.delete(uri); this.prewriteErrors.delete(uri); this.clearWarning(uri); }).catch(error => {
      if (!this.errors.has(uri) || isRetryableError(this.errors.get(uri)) || this.prewriteErrors.has(uri)) {
        const previous = this.errors.get(uri);
        if (this.errors.has(uri) && (previous?.code !== error?.code || previous?.message !== error?.message)) this.clearWarning(uri);
        this.errors.set(uri, error);
        if (restorationBlocked || executed && isPrewriteFailure()) this.prewriteErrors.add(uri); else this.prewriteErrors.delete(uri);
      }
      this.warning(uri, this.errors.get(uri));
    });
    return this.serial;
  }
  removeClean(uri) {
    if (this.cleanRemovals.get(uri)?.state === 'pending') return;
    const removal = { state: 'pending' }; this.cleanRemovals.set(uri, removal); let prewriteConflict = false;
    const queued = this.enqueue(uri, async () => {
      const current = this.tracked.get(uri);
      if (current?.document.dirty) {
        current.hadDirty = true;
        if (this.cleanRemovals.get(uri) === removal) this.cleanRemovals.delete(uri);
        return;
      }
      const separate=(this.editors.all || []).filter(widget=>!widget.isDisposed && widget.getResourceUri()?.toString()===uri && widget.editor?.document && widget.editor.document!==current?.document);
      if (current && separate.length) {
        // A different open model may still contain unsaved work even when
        // the tracked model was saved. Keep the shared original backup.
        for (const widget of separate) if(widget.editor.document.dirty)this.captureSeparate(widget,uri,current,false);
        if (this.cleanRemovals.get(uri) === removal) this.cleanRemovals.delete(uri);
        return;
      }
      const predecessors = [...(this.detachedCheckpoints.get(uri) || [])];
      try {
        // A reopened editor can contain different work from an unsaved
        // closed capture. A save of that other text is not permission to
        // discard the original capture.
        if (predecessors.length) {
          let currentText;
          try { if (current) currentText = current.document.getText(); }
          catch (error) { prewriteConflict = true; throw error; }
          if (!current || predecessors.some(entry => entry.text !== currentText)) {
            prewriteConflict = true; throw Error('An earlier closed draft differs and needs review.');
          }
        }
        const expected=this.snapshots.get(uri) || null;
        const receipt=this.confirmRemoval(await this.service.removeSnapshot(uri, expected),expected);
        this.advanceGeneration(receipt); if(this.snapshots.get(uri)===expected)this.snapshots.delete(uri);
        if (!this.tracked.get(uri)?.document.dirty) this.forgetDetached(uri, predecessors);
        if (this.cleanRemovals.get(uri) === removal) this.cleanRemovals.delete(uri);
      }
      catch (error) {
        // A stale snapshot was rejected before mutation. Do not retry this
        // obsolete removal, but let a later edit reach conflict handling.
        const stale = isConflictError(error); if (stale) prewriteConflict = true;
        if (this.cleanRemovals.get(uri) === removal) {
          if (!stale && (prewriteConflict || isRetryableError(error))) removal.state = 'retry'; else this.cleanRemovals.delete(uri);
        }
        throw error;
      }
    }, () => prewriteConflict);
    // A previous UNKNOWN can stop the queued task before it executes. Do not
    // turn that blocked request into a retryable removal.
    void queued.then(() => { if (this.cleanRemovals.get(uri) === removal && removal.state === 'pending') this.cleanRemovals.delete(uri); });
  }
  forgetDetached(uri, entries) {
    const current = this.detachedCheckpoints.get(uri); if (!current) return;
    for (const entry of entries) current.delete(entry);
    if (!current.size) this.detachedCheckpoints.delete(uri);
  }
  latchCopyUnknown(uri, error) {
    if (!this.errors.has(uri) || isRetryableError(this.errors.get(uri)) || this.prewriteErrors.has(uri)) {
      this.errors.set(uri, error); this.prewriteErrors.delete(uri);
    }
  }
  recoverDetachedConflicts(uri, entries) {
    for (const entry of entries) entry.state = 'materializing';
    let prewriteFailed = true;
    const queued = this.enqueue(uri, async () => {
      try {
        for(const entry of entries) {
          const monitor=entry.monitor;
          if(monitor && this.errors.has(monitor.uri) && !isRetryableError(this.errors.get(monitor.uri)) && !this.prewriteErrors.has(monitor.uri)) {
            prewriteFailed=false;throw this.errors.get(monitor.uri);
          }
        }
        const listing = await this.service.list();
        if (listing?.status !== 'ready' || !Array.isArray(listing.entries)) throw Error(listing?.warning || 'Draft recovery is not ready for conflict copies.');
        const reserved = new Set(listing.entries.map(item => item.uri));
        for (const item of this.tracked.keys()) reserved.add(item);
        for (const values of this.detachedCheckpoints.values()) for (const value of values) if (value.copy) reserved.add(value.copy.uri);
        for (const entry of entries) {
          if (!this.detachedCheckpoints.get(uri)?.has(entry)) continue;
          if (!entry.copy) {
            let recovered;
            for (let attempt = 0; attempt < 16; attempt++) {
              const candidate = URI.fromComponents({ scheme: 'untitled', path: `Recovered-${generateUuid()}-${new URI(uri).path.base}` }).toString();
              if (!reserved.has(candidate)) { recovered = candidate; reserved.add(candidate); break; }
            }
            if (!recovered) throw Error('A unique recovered draft could not be allocated.');
            entry.copy = { uri: recovered };
          }
          const copy = entry.copy;
          if (this.errors.has(copy.uri) && !isRetryableError(this.errors.get(copy.uri)) && !this.prewriteErrors.has(copy.uri)) { prewriteFailed = false; throw this.errors.get(copy.uri); }
          if (!copy.widget) copy.widget = await this.editors.open(new URI(copy.uri), { mode: 'reveal', preview: false });
          const document = copy.widget?.editor?.document;
          if (!document || copy.widget.isDisposed) throw Error('The recovered draft editor is unavailable.');
          if (!copy.applied) {
            if (document.dirty) throw Error('The recovered draft is already open with unsaved changes.');
            try { document.applySnapshot({ value: entry.text }); copy.applied = true; }
            catch (error) { prewriteFailed = false; this.latchCopyUnknown(copy.uri, error); throw error; }
          }
          if (!document.dirty || document.getText() !== entry.text) throw Error('The recovered draft changed and needs review.');
          prewriteFailed = false;
          try { const saved={ uri: copy.uri, text: entry.text, baseHash: null },expected=this.snapshots.get(copy.uri) || null;this.remember(saved,await this.service.upsertSnapshot(saved,expected),expected); }
          catch (error) {
            if (isConflictError(error)) prewriteFailed = true;
            else if (!isRetryableError(error)) this.latchCopyUnknown(copy.uri, error);
            throw error;
          }
          this.errors.delete(copy.uri); this.prewriteErrors.delete(copy.uri); this.clearWarning(copy.uri);
          this.forgetDetached(uri, [entry]); entry.state = 'done'; prewriteFailed = true;
        }
      } catch (error) {
        const retry = prewriteFailed || isRetryableError(error);
        for (const entry of entries) if (entry.state === 'materializing') { entry.state = retry ? 'retry' : 'blocked'; entry.error = error; entry.hasError = true; }
        throw error;
      }
    }, () => prewriteFailed);
    void queued.then(() => { for (const entry of entries) if (entry.state === 'materializing') entry.state = 'blocked'; });
  }
  checkpointDetached(uri, entry) {
    if (entry.state === 'pending') return;
    entry.state = 'pending'; let prewriteFailed = false;
    const queued = this.enqueue(uri, async () => {
      try {
        if(entry.monitor && this.errors.has(entry.monitor.uri) && !isRetryableError(this.errors.get(entry.monitor.uri)) && !this.prewriteErrors.has(entry.monitor.uri))
          throw this.errors.get(entry.monitor.uri);
        // A reopened editor owns the current content. Keep the old capture
        // until that editor is safely checkpointed or explicitly saved.
        const { record, text } = entry;
        const matchesReopened = () => { const current = this.tracked.get(uri); return !current || (!current.document.dirty && current.document.getText() === text); };
        try { if (!matchesReopened()) { prewriteFailed = true; throw entry.hasError ? entry.error : Error('The original closed draft needs review.'); } }
        catch (error) { prewriteFailed = true; throw error; }
        if (record.retryBaseline) { record.baseline = record.readBaseline(text, true); record.retryBaseline = false; }
        const originalBaseline = record.baseline, original = await originalBaseline;
        if (original.failed) { prewriteFailed = true; if (record.baseline === originalBaseline) record.retryBaseline = true; throw original.error; }
        const predecessors = [...(this.detachedCheckpoints.get(uri) || [])].filter(value => value === entry || value.state === 'retry');
        if (predecessors.some(value => value.text !== text)) { prewriteFailed = true; throw Error('Earlier closed drafts differ and need review.'); }
        try { if (!matchesReopened()) throw Error('The reopened draft changed and needs review.'); }
        catch (error) { prewriteFailed = true; throw error; }
        const saved={ uri, text, baseHash: original.hash };
        try { const expected=this.snapshots.get(uri) || null;this.remember(saved,await this.service.upsertSnapshot(saved,expected),expected); }
        catch (error) { if(isConflictError(error))prewriteFailed=true;throw error; }
        let unchanged = false;
        try { unchanged = matchesReopened(); } catch {}
        if (unchanged) { this.forgetDetached(uri, predecessors); entry.state = 'done'; }
        else entry.state = 'retry';
      } catch (error) {
        entry.error = error; entry.hasError = true;
        entry.state = prewriteFailed || isRetryableError(error) ? 'retry' : 'blocked';
        throw error;
      }
    }, () => prewriteFailed);
    void queued.then(() => {
      if (entry.state === 'pending') { entry.state = this.prewriteErrors.has(uri) ? 'retry' : 'blocked'; entry.hasError = this.errors.has(uri); entry.error = this.errors.get(uri); }
    });
  }
  track(widget) {
    const uri = widget.getResourceUri()?.toString(), document = widget.editor.document;
    if (!uri || !['file', 'untitled'].includes(new URI(uri).scheme)) return;
    if (this.tracked.has(uri)) {
      const record=this.tracked.get(uri);if(document!==record.document)this.monitorSeparate(widget,uri,document);
      this.watchClose(widget, uri, record);return;
    }
    const adopted=this.stopSeparate(widget,true);
    const readBaseline = (snapshot, hasSnapshot = false) => {
      try { return Promise.resolve(this.service.getBaseline(uri, hasSnapshot ? snapshot : document.getText())).catch(error => ({ failed: true, error })); }
      catch (error) { return Promise.resolve({ failed: true, error }); }
    };
    const record = { widget, document, adopted, hadDirty: document.dirty, baseline: readBaseline(), readBaseline, retryBaseline: false };
    this.tracked.set(uri, record);
    const schedule = () => {
      this.changeGeneration++;
      clearTimeout(record.timer);
      if (!document.dirty) {
        record.baseline = readBaseline(); record.retryBaseline = false;
        if (record.hadDirty) { record.hadDirty = false; this.removeClean(uri); }
      } else {
        // A clean-editor conflict warning has no recovery action. If that
        // editor becomes dirty, allow the checkpoint conflict to offer one.
        if (!record.hadDirty && this.prewriteErrors.has(uri) && isConflictError(this.errors.get(uri))) this.clearWarning(uri);
        if (this.cleanRemovals.get(uri)?.state === 'retry') this.cleanRemovals.delete(uri);
        record.hadDirty = true; record.timer = setTimeout(() => this.checkpoint(uri, record), 200);
      }
    };
    record.content = document.onContentChanged(schedule); record.dirty = document.onDirtyChanged(schedule);
    this.watchClose(widget, uri, record);
    if (document.dirty) schedule();
  }
  checkpoint(uri, record) {
    const document = record.document;
    let version, text;
    try { version = document.version; text = document.getText(); }
    catch (error) { this.enqueue(uri, () => { throw error; }, () => true); return; }
    let baselineFailed = false;
    this.enqueue(uri, async () => {
      // Retrying a read is safe only after the mutation guard above. The
      // backend returns a null baseline if this captured text differs from
      // disk, preserving conflict-copy recovery instead of claiming a match.
      if (record.retryBaseline) { record.baseline = record.readBaseline(text, true); record.retryBaseline = false; }
      const originalBaseline = record.baseline, baseline = await originalBaseline;
      if (baseline.failed) { baselineFailed = true; if (record.baseline === originalBaseline) record.retryBaseline = true; throw baseline.error; }
      if (document.dirty && document.version === version) {
        const predecessors = [...(this.detachedCheckpoints.get(uri) || [])];
        if (predecessors.some(entry => entry.text !== text)) { baselineFailed = true; throw Error('An earlier closed draft differs and needs review.'); }
        const saved={ uri, text, baseHash: baseline.hash };
        try { const expected=this.snapshots.get(uri) || null;this.remember(saved,await this.service.upsertSnapshot(saved,expected),expected); }
        catch (error) { if(isConflictError(error))baselineFailed=true;throw error; }
        if (this.tracked.get(uri) === record && document.dirty && document.version === version) {
          this.forgetDetached(uri, predecessors);this.retireAdopted(uri,record,version,text);
        }
      }
    }, () => baselineFailed);
  }
  async flush() {
    // The original archive can still be restoring before any editor exists.
    // A close barrier must not treat that empty tracking set as a completed
    // or successful restoration.
    if (this.restoration) await this.whenRestored();
    for (;;) {
      const generation = this.changeGeneration, observed = [], separate = [], capturedDocuments=new Map(), retriedMonitors=new Set();
      for (const widget of this.editors.all || []) {
        if (widget.isDisposed) continue;
        const uri=widget.getResourceUri()?.toString(),record=this.tracked.get(uri),document=widget.editor?.document;
        if (!record || !document || document===record.document) continue;
        separate.push({widget,document,dirty:document.dirty,version:document.version});
        const monitor=this.separateMonitors.get(widget),failure=monitor && this.errors.get(monitor.uri);
        if(monitor && this.errors.has(monitor.uri)) {
          if(isRetryableError(failure) && !retriedMonitors.has(monitor)) {
            retriedMonitors.add(monitor);clearTimeout(monitor.timer);
            if(document.dirty)this.checkpointSeparate(monitor);else this.retireSeparate(monitor);
          }
          continue;
        }
        if (document.dirty) {
          const uris=capturedDocuments.get(document)||new Set();
          if(!uris.has(uri)) { uris.add(uri);capturedDocuments.set(document,uris);this.captureSeparate(widget,uri,record,false); }
        }
      }
      for (const [uri, entries] of this.detachedCheckpoints) {
        const captured = [...entries];
        if (!captured.length || !captured.every(entry => entry.state === 'retry')) continue;
        const current = this.tracked.get(uri); let text;
        try { text = current?.document.getText(); }
        catch (error) { this.enqueue(uri, () => { throw error; }, () => true); continue; }
        if (captured.some(entry => isConflictError(entry.error)) || (current ? captured.some(entry => entry.text !== text) : captured.some(entry => entry.text !== captured[0].text)))
          this.recoverDetachedConflicts(uri, captured);
      }
      for (const [uri, record] of this.tracked) {
        observed.push({ uri, record, dirty: record.document.dirty, version: record.document.version });
        clearTimeout(record.timer);
        if (record.document.dirty) { record.hadDirty = true; this.checkpoint(uri, record); }
        else if (record.hadDirty) { record.hadDirty = false; this.removeClean(uri); }
      }
      for (const [uri, removal] of this.cleanRemovals) if (removal.state === 'retry') {
        if (this.tracked.get(uri)?.document.dirty) this.cleanRemovals.delete(uri); else this.removeClean(uri);
      }
      for (const [uri, entries] of this.detachedCheckpoints) if (!this.tracked.has(uri)) {
        const captured = [...entries];
        if (captured.length && captured.every(entry => entry.state === 'retry')) {
          if (captured.some(entry => entry.text !== captured[0].text)) this.enqueue(uri, () => { throw Error('Earlier closed drafts differ and need review.'); }, () => true);
          else this.checkpointDetached(uri, captured[captured.length - 1]);
        }
      }
      for (const [uri, entries] of this.detachedCheckpoints) {
        const current = this.tracked.get(uri), captured = [...entries];
        if (current && !current.document.dirty && captured.length && captured.every(entry => entry.state === 'retry' && entry.text === captured[0].text)) {
          let same = false;
          try { same = current.document.getText() === captured[0].text; }
          catch (error) { this.enqueue(uri, () => { throw error; }, () => true); }
          if (same) this.checkpointDetached(uri, captured[captured.length - 1]);
        }
      }
      // A restoration retry may have appended the original checkpoint while
      // this barrier was waiting. Drain it before evaluating stale errors.
      let pending=this.serial;
      for(;;) { await pending;if(pending===this.serial)break;pending=this.serial; }
      if (this.errors.size) throw this.errors.values().next().value;
      // A model can change before its notification reaches this contribution.
      // Do not close on a stale clean/dirty decision or obsolete version.
      const currentSeparate=(this.editors.all || []).filter(widget=>{
        if(widget.isDisposed)return false;
        const uri=widget.getResourceUri()?.toString(),record=this.tracked.get(uri),document=widget.editor?.document;
        return !!record && !!document && document!==record.document;
      });
      const unchanged = observed.length === this.tracked.size && observed.every(({ uri, record, dirty, version }) =>
        this.tracked.get(uri) === record && record.document.dirty === dirty && record.document.version === version) &&
        currentSeparate.length===separate.length && separate.every(({widget,document,dirty,version})=>currentSeparate.includes(widget) && widget.editor.document===document && document.dirty===dirty && document.version===version);
      const retryRemoval = [...this.cleanRemovals].some(([uri, removal]) => removal.state === 'retry' && !this.tracked.get(uri)?.document.dirty);
      if (generation === this.changeGeneration && pending === this.serial && unchanged && !retryRemoval) return;
    }
  }
  async whenRestored() {
    if (!this.restoration) throw Error('Original draft recovery has not started.');
    if (await this.restoration !== 'ready') throw Error('Original draft recovery is unavailable.');
  }
  monitorSeparate(widget,uri,document) {
    if(this.separateMonitors.has(widget))return;
    const existing=this.separateDocuments.get(document);
    if(existing?.live && existing.sourceUri===uri) { existing.widgets.add(widget);this.separateMonitors.set(widget,existing);return; }
    const name=new URI(uri).path.base.replace(/[^a-zA-Z0-9._-]/g,'_').slice(-100)||'file';
    const copyUri=URI.fromComponents({scheme:'untitled',path:`Recovered-${generateUuid()}-${name}`}).toString();
    const monitor={uri:copyUri,sourceUri:uri,document,widgets:new Set([widget]),live:true};this.separateMonitors.set(widget,monitor);this.separateDocuments.set(document,monitor);this.separateCopies.set(copyUri,monitor);
    const schedule=()=>{
      this.changeGeneration++;clearTimeout(monitor.timer);
      if(document.dirty)monitor.timer=setTimeout(()=>this.checkpointSeparate(monitor),200);
      else this.retireSeparate(monitor);
    };
    monitor.content=document.onContentChanged(schedule);monitor.dirty=document.onDirtyChanged(schedule);
    if(document.dirty)schedule();
  }
  stopSeparate(widget,all=false) {
    const monitor=this.separateMonitors.get(widget);if(!monitor)return;
    this.separateMonitors.delete(widget);monitor.widgets.delete(widget);
    if(!all && monitor.widgets.size)return;
    for(const other of monitor.widgets)this.separateMonitors.delete(other);monitor.widgets.clear();
    monitor.live=false;clearTimeout(monitor.timer);monitor.content.dispose();monitor.dirty.dispose();
    if(this.separateDocuments.get(monitor.document)===monitor)this.separateDocuments.delete(monitor.document);
    if(this.separateCopies.get(monitor.uri)===monitor)this.separateCopies.delete(monitor.uri);
    // Once the view is handed off or captured, a confirmed prewrite failure
    // on its old copy can be retired. The enqueue guard keeps UNKNOWN intact.
    if(monitor.pending || isRetryableError(this.errors.get(monitor.uri)))this.enqueue(monitor.uri,async()=>{});
    return monitor;
  }
  copyIsOpen(uri) {
    return this.tracked.has(uri) || (this.editors.all || []).some(widget=>!widget.isDisposed && widget.getResourceUri()?.toString()===uri);
  }
  retireAdopted(uri,record,version,text) {
    const monitor=record.adopted;if(!monitor || !monitor.confirmed || monitor.confirmed.text!==text)return;
    if(this.prewriteErrors.has(monitor.uri) && isConflictError(this.errors.get(monitor.uri)))return;
    let prewriteConflict=false;
    this.enqueue(monitor.uri,async()=>{
      const document=record.document,original=this.snapshots.get(uri),expected=this.snapshots.get(monitor.uri);
      if(this.tracked.get(uri)!==record || record.adopted!==monitor || !document.dirty || document.version!==version || document.getText()!==text ||
         !original || original.entry.text!==text || !expected || expected.entry.text!==text || this.copyIsOpen(monitor.uri))return;
      let receipt;try { receipt=this.confirmRemoval(await this.service.removeSnapshot(monitor.uri,expected),expected); }
      catch(error) { if(isConflictError(error))prewriteConflict=true;throw error; }
      this.advanceGeneration(receipt);if(this.snapshots.get(monitor.uri)===expected)this.snapshots.delete(monitor.uri);
      if(record.adopted===monitor)record.adopted=undefined;
    },()=>prewriteConflict);
  }
  checkpointSeparate(monitor) {
    let text,version;try{text=monitor.document.getText();version=monitor.document.version;}
    catch(error){this.trackSeparatePending(monitor,this.enqueue(monitor.uri,()=>{throw error;},()=>true));return;}
    let prewriteConflict=false;
    this.trackSeparatePending(monitor,this.enqueue(monitor.uri,async()=>{
      if(!monitor.live || ![...monitor.widgets].some(widget=>!widget.isDisposed && widget.editor.document===monitor.document) || !monitor.document.dirty || monitor.document.version!==version)return;
      const saved={uri:monitor.uri,text,baseHash:null},expected=this.snapshots.get(monitor.uri)||null;
      try { this.remember(saved,await this.service.upsertSnapshot(saved,expected),expected); }
      catch(error) { if(isConflictError(error))prewriteConflict=true;throw error; }
      monitor.confirmed={version,text};
    },()=>prewriteConflict));
  }
  retireSeparate(monitor) {
    if(this.prewriteErrors.has(monitor.uri) && isConflictError(this.errors.get(monitor.uri)))return;
    let prewriteConflict=false;
    this.trackSeparatePending(monitor,this.enqueue(monitor.uri,async()=>{
      const document=monitor.document,expected=this.snapshots.get(monitor.uri),confirmed=monitor.confirmed;
      if(!monitor.live || ![...monitor.widgets].some(widget=>!widget.isDisposed && widget.editor.document===document) || document.dirty || !expected || !confirmed || this.copyIsOpen(monitor.uri) ||
         expected.entry.text!==confirmed.text || document.getText()!==confirmed.text)return;
      let receipt;try { receipt=this.confirmRemoval(await this.service.removeSnapshot(monitor.uri,expected),expected); }
      catch(error) { if(isConflictError(error))prewriteConflict=true;throw error; }
      this.advanceGeneration(receipt);if(this.snapshots.get(monitor.uri)===expected)this.snapshots.delete(monitor.uri);
      if(monitor.confirmed===confirmed)monitor.confirmed=undefined;
    },()=>prewriteConflict));
  }
  trackSeparatePending(monitor,operation) {
    monitor.pending=(monitor.pending||0)+1;
    void operation.then(()=>{monitor.pending--;});
  }
  captureSeparate(widget,uri,record,queue) {
    const document=widget.editor.document;let text,version;
    try { version=document.version;text=document.getText(); }
    catch(error) { this.enqueue(uri,()=>{throw error;},()=>true);return; }
    const monitor=this.separateMonitors.get(widget);
    if(monitor?.confirmed?.version===version && monitor.confirmed.text===text && this.snapshots.get(monitor.uri)?.entry.text===text)return;
    const previous=this.separateCaptures.get(widget);
    const savedUri=previous?.entry.copy?.uri || uri;
    const stillSaved=previous?.entry.state==='done' && this.snapshots.get(savedUri)?.entry.text===text;
    if(previous && previous.document===document && previous.version===version && previous.text===text &&
       (stillSaved || this.detachedCheckpoints.get(uri)?.has(previous.entry))) return;
    const shadow={readBaseline:record.readBaseline,baseline:record.readBaseline(text,true),retryBaseline:false};
    const entry={record:shadow,monitor,text,state:queue?'new':'retry'},entries=this.detachedCheckpoints.get(uri)||new Set();
    entries.add(entry);this.detachedCheckpoints.set(uri,entries);this.separateCaptures.set(widget,{document,version,text,entry});
    if(queue)this.checkpointDetached(uri,entry);
  }
  watchClose(widget, uri, record) {
    record.watchedWidgets ||= new WeakSet();
    if (record.watchedWidgets.has(widget)) return;
    record.watchedWidgets.add(widget);
    const capture = () => {
      if (this.tracked.get(uri) !== record) return;
      const document = widget.editor.document;
      if (document !== record.document) {
        const shared=this.editors.all.find(other=>other!==widget && !other.isDisposed && other.getResourceUri()?.toString()===uri && other.editor?.document===document);
        if(shared) { this.track(shared);this.stopSeparate(widget);return; }
        // Separate models for the same URI can hold different unsaved text.
        // Capture this view independently before its own model is released.
        if (document.dirty) this.captureSeparate(widget,uri,record,true);
        this.stopSeparate(widget);
        return;
      }
      const others = this.editors.all.filter(item => item !== widget && !item.isDisposed && item.getResourceUri()?.toString() === uri);
      const shared = others.find(item => item.editor.document === record.document);
      if (shared) { record.widget = shared; this.watchClose(shared, uri, record); return; }
      // Capture while the model still exists: disposal can cancel a pending
      // debounce before its latest dirty contents have reached the journal.
      // A clean model still follows the explicit save/discard removal path.
      if (record.document.dirty) {
        let text, captureFailed = false, captureError;
        try { text = record.document.getText(); } catch (error) { captureFailed = true; captureError = error; }
        if (captureFailed) this.enqueue(uri, () => { throw captureError; }, () => true);
        else {
          const entry = { record, text, state: 'new' }, entries = this.detachedCheckpoints.get(uri) || new Set();
          entries.add(entry); this.detachedCheckpoints.set(uri, entries); this.checkpointDetached(uri, entry);
        }
      }
      clearTimeout(record.timer); record.content.dispose(); record.dirty.dispose(); this.tracked.delete(uri);
      // The framework reverts after an explicit Don't Save. Reload/disconnect
      // of a dirty model retains its checkpoint instead of discarding it.
      if (record.hadDirty && !record.document.dirty) this.removeClean(uri);
      // Rebind every remaining view to the replacement record. Otherwise a
      // third view would retain only its old, now inert close callback.
      for (const other of others) this.track(other);
    };
    // EditorWidget's onDispose fires after its editor/model disposables have
    // run. The collection is LIFO, so register ahead of model retirement.
    if (typeof widget.toDispose?.push === 'function') widget.toDispose.push({ dispose: capture });
    else widget.onDispose(capture);
  }
  async restore() {
    let result;
    try { result = await this.service.list(); }
    catch (error) {
      // Only a classified prewrite refusal is retryable. An arbitrary rejected
      // response remains unknown and must preserve its original failure.
      if (!isRetryableError(error)) throw error;
      if (!Object.hasOwn(this, 'recoveryReadFailure')) this.recoveryReadFailure = error;
      let detail; try { detail = typeof error?.message === 'string' && error.message ? error.message.slice(0,2048) : undefined; } catch {}
      result = { status: 'unavailable', entries: [], warning: detail || 'Original draft recovery is unavailable. Existing backups were kept.' };
    }
    // Only a complete, recognized listing may drive editor changes or
    // migration. An unavailable response carrying entries is contradictory:
    // it cannot prove that those entries are the complete original archive.
    if (!result || !Array.isArray(result.entries) || !['ready', 'read-only', 'unavailable'].includes(result.status) || result.status === 'unavailable' && result.entries.length !== 0)
      throw Error('Draft recovery returned an invalid listing. Existing backups were kept.');
    // Older recovery providers may omit a generation, but a supplied value
    // must satisfy the store contract before any editor or migration changes.
    if (result.generation !== undefined && (!Number.isSafeInteger(result.generation) || result.generation < 0 || result.entries.length && result.generation === 0))
      throw Error('Draft recovery returned an invalid listing. Existing backups were kept.');
    const identities = new Set();
    for (const entry of result.entries) {
      if (!entry || typeof entry.uri !== 'string' || typeof entry.text !== 'string' ||
          entry.baseHash !== null && (typeof entry.baseHash !== 'string' || !/^[a-f0-9]{64}$/.test(entry.baseHash)) || identities.has(entry.uri))
        throw Error('Draft recovery returned an invalid listing. Existing backups were kept.');
      let uri; try { uri = new URI(entry.uri); } catch { throw Error('Draft recovery returned an invalid listing. Existing backups were kept.'); }
      if (!['file', 'untitled'].includes(uri.scheme) || uri.query || uri.fragment) throw Error('Draft recovery returned an invalid listing. Existing backups were kept.');
      identities.add(entry.uri);
    }
    if(result?.status==='unavailable' && Array.isArray(result.entries) && result.entries.length===0) {
      this.retryableUnavailable=true;
      const action='Retry draft recovery';
      try { Promise.resolve(this.messages.warn(result.warning || 'Original draft recovery is unavailable.',action))
        .then(choice=>choice===action?this.retryRestoration():undefined).catch(error=>this.warning('restore',error)); } catch {}
      return 'unavailable';
    }
    this.retryableUnavailable=false;
    let generation = result.generation; this.knownGeneration=generation;
    // A prior copy write may have succeeded even when its acknowledgement was
    // lost. Identical text is not proof that an untitled draft belongs to that
    // original, so preserve both and do not replay migration automatically.
    const untitled = result.entries.filter(entry => new URI(entry.uri).scheme === 'untitled');
    const ambiguous = new Set(result.entries.filter(entry => new URI(entry.uri).scheme === 'file' && untitled.some(copy => copy.text === entry.text)).map(entry => entry.uri));
    // Identical text alone does not imply a lost copy acknowledgement. If the
    // original disk baseline is still confirmed, both drafts can be restored
    // independently without migrating or deleting either one.
    const confirmed = new Map();
    for (const entry of result.entries) {
      if (!ambiguous.has(entry.uri) || !entry.baseHash) continue;
      const uri=new URI(entry.uri);let widget;
      try { widget=await this.editors.open(uri,{mode:'reveal',preview:false}); }
      catch (error) { if (!(error instanceof FileOperationError && error.fileOperationResult===1)) throw error; }
      const document=widget?.editor?.document;if(!document || document.dirty)continue;
      const version=document.version,baseline=await this.service.getBaseline(entry.uri,document.getText());
      if(!document.dirty && document.version===version && baseline?.hash===entry.baseHash) { ambiguous.delete(entry.uri);confirmed.set(entry.uri,{widget,document,version}); }
    }
    const status = ambiguous.size ? 'read-only' : result.status;
    if (ambiguous.size) {
      try { Promise.resolve(this.messages.warn('Matching drafts need review. Original backups were kept and automatic recovery writes are paused.')).catch(() => {}); } catch {}
    }
    const reserved = new Set(result.entries.map(entry => entry.uri));
    for (const widget of this.editors.all || []) { const uri = widget.getResourceUri()?.toString(); if (uri) reserved.add(uri); }
    if (result.warning) {
      try { Promise.resolve(this.messages.warn(result.warning)).catch(() => {}); } catch {}
    }
    for (const entry of result.entries) {
      const uri = new URI(entry.uri);
      let widget, baseline;
      // A failed open or baseline lookup does not prove that the file changed.
      // Leave the original snapshot untouched and surface the actual failure.
      try { widget = confirmed.get(entry.uri)?.widget || await this.editors.open(uri, { mode: 'reveal', preview: false }); }
      catch (error) {
        // Only the framework's explicit not-found result confirms deletion.
        // Connection, access and unknown errors retain the original record.
        if (!(uri.scheme === 'file' && error instanceof FileOperationError && error.fileOperationResult === 1)) throw error;
      }
      if (widget && widget.editor.document.dirty) widget = undefined;
      if (widget) {
        const editor = widget.editor, document = editor.document, version = document.version;
        baseline = await this.service.getBaseline(entry.uri, document.getText());
        // The baseline belongs to the exact model read above, not another
        // document that happens to have the same version number.
        if (widget.isDisposed || widget.editor !== editor || editor.document !== document)
          throw Error('The original draft changed during recovery. Existing backups were kept.');
        if (document.dirty || document.version !== version) widget = undefined;
      }
      const preflight=confirmed.get(entry.uri);
      if(preflight && (!widget || widget.editor.document!==preflight.document || widget.editor.document.version!==preflight.version || baseline?.hash!==entry.baseHash)) throw Error('The original draft changed during recovery. Existing backups were kept.');
      if (widget && (uri.scheme === 'untitled' || entry.baseHash && baseline?.hash === entry.baseHash)) {
        widget.editor.document.applySnapshot({ value: entry.text });
        this.snapshots.set(entry.uri,{entry:{...entry},generation});
      } else {
        if (ambiguous.has(entry.uri)) continue;
        // Keep the newer file on disk. A recovered untitled copy is backed up
        // before the old journal record is retired; neither is auto-saved.
        let recovered;
        for (let attempt = 0; attempt < 16; attempt++) {
          const candidate = URI.fromComponents({ scheme: 'untitled', path: `Recovered-${generateUuid()}-${uri.path.base}` });
          if (!reserved.has(candidate.toString())) { recovered = candidate; reserved.add(candidate.toString()); break; }
        }
        if (!recovered) throw Error('A unique recovered draft could not be allocated.');
        const copy = await this.editors.open(recovered, { mode: 'reveal', preview: false });
        if (copy.editor.document.dirty) throw Error('The recovered draft is already open with unsaved changes.');
        copy.editor.document.applySnapshot({ value: entry.text });
        if (status === 'read-only') {
          // The older snapshot is still the durable original. A damaged store
          // cannot accept a copy or retire that snapshot; keep the editor open.
          try { Promise.resolve(this.messages.warn('The recovered copy is not backed up automatically. Save it before closing this window.')).catch(() => {}); } catch {}
          continue;
        }
        const recoveredEntry = { uri: recovered.toString(), text: entry.text, baseHash: null };
        if (typeof this.service.relocate === 'function') {
          if (!Number.isSafeInteger(generation) || generation<1) throw Error('Original draft generation is unavailable. Existing backups were kept.');
          const receipt=await this.service.relocate(entry.uri, entry, recoveredEntry, generation);
          if (!receipt || receipt.status!=='saved' || receipt.generation!==generation+1) throw Error('Original draft relocation acknowledgement is unavailable. Existing backups were kept.');
          this.advanceGeneration(receipt);this.snapshots.delete(entry.uri);this.snapshots.set(recoveredEntry.uri,{entry:recoveredEntry,generation:receipt.generation});generation=receipt.generation;
        }
        else { const copied=await this.service.upsertSnapshot(recoveredEntry,null);this.remember(recoveredEntry,copied);if(Number.isSafeInteger(generation) && copied?.generation!==generation+1)throw Error('The original draft changed. Existing backups were kept.');const expected={entry,generation:copied.generation},retired=this.confirmRemoval(await this.service.removeSnapshot(entry.uri,expected),expected);this.advanceGeneration(retired);this.snapshots.delete(entry.uri);generation=retired.generation; }
        try { Promise.resolve(this.messages.info('The file changed since this draft was backed up. Your draft was opened as a recovered copy.')).catch(() => {}); } catch {}
      }
    }
    return status;
  }
}
module.exports = { DraftRecoveryContribution };
