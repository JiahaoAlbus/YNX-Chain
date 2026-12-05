const URI = require('@theia/core/lib/common/uri').default;
const { readProjectContext, retryWhenProjectContextAvailable } = require('./bounded-project-context');
// A URL fragment is navigation, not a newly opened native project.
class LocalWorkspaceContext {
  constructor(workspace, context, commands, messages, target = window, translate = (key, text) => text, options = {}) { Object.assign(this, { workspace, context, commands, messages, target, translate }); this.stopped = false; this.contextTimeoutMs = options.contextTimeoutMs ?? 1000; this.pickerTimeoutMs = options.pickerTimeoutMs ?? 10000; this.workspaceReadyTimeoutMs = options.workspaceReadyTimeoutMs ?? 15000; this.readyWaiters = new Set(); }
  waitForResult(get,timeoutMs,message) {
    return new Promise((resolve,reject)=>{
      let settled=false,timer;
      const finish=(failed,value)=>{if(settled)return;settled=true;clearTimeout(timer);this.readyWaiters.delete(cancel);failed?reject(value):resolve(value);};
      const cancel=()=>finish(false);this.readyWaiters.add(cancel);
      if(this.stopped){cancel();return;}
      timer=setTimeout(()=>finish(true,Error(message)),timeoutMs);
      let pending;try{pending=get();}catch(error){finish(true,error);return;}
      Promise.resolve(pending).then(value=>finish(false,value),error=>finish(true,error));
    });
  }
  waitForWorkspaceReady() { return this.waitForResult(()=>this.workspace.ready,this.workspaceReadyTimeoutMs,'Workspace readiness timed out.'); }
  canOpenFolder() { return !this.stopped && (!!this.target.webkit?.messageHandlers?.ynxLocalWorkbench || this.windowsNative && !!this.boundRoot && typeof this.target.chrome?.webview?.postMessage === 'function'); }
  openWindowsFolder() {
    if (this.pendingPicker) return this.pendingPicker;
    if (this.unknownPicker) return Promise.reject(Error('The original project picker request is unconfirmed. Wait for its original response before retrying.'));
    const webview = this.target.chrome?.webview, id = this.target.crypto?.randomUUID?.();
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id || '') || typeof webview?.addEventListener !== 'function' || typeof webview?.removeEventListener !== 'function') throw Error('The original project picker is unavailable.');
    let resolve, reject, timer, settled = false;
    const pending = new Promise((ok, fail) => { resolve = ok; reject = fail; });
    const listener = event => {
      const value = event?.data;
      if (!value || Object.keys(value).sort().join(',') !== 'action,requestId,status' || value.action !== 'folder-picker' || value.requestId !== id || !['accepted', 'unavailable'].includes(value.status)) return;
      if (this.unknownPicker === id) { cleanup(); return; }
      finish(value.status === 'accepted' ? undefined : Error('The original project picker is unavailable.'));
    };
    const cleanup = () => {
      try { webview.removeEventListener('message', listener); } catch {}
      if (this.unknownPicker === id) this.unknownPicker = undefined;
      if (this.cancelPicker === cancel) this.cancelPicker = undefined;
    };
    const finish = (error, uncertain = false) => {
      if (settled) return; settled = true; clearTimeout(timer);
      if (this.pendingPicker === pending) this.pendingPicker = undefined;
      if (uncertain && !this.stopped) this.unknownPicker = id; else cleanup();
      error ? reject(error) : resolve({ status: 'accepted' });
    };
    const cancel = () => { if (this.unknownPicker === id) cleanup(); else finish(Error('The original project picker request is unconfirmed.')); };
    this.pendingPicker = pending;
    this.cancelPicker = cancel;
    // Do not dispatch if there is no listener for the original receipt.
    try { webview.addEventListener('message', listener); timer = setTimeout(() => finish(Error('The original project picker request is unconfirmed.'), true), this.pickerTimeoutMs); }
    catch (error) { finish(error); return pending; }
    try { webview.postMessage('ynx-open-folder:' + id); } catch (error) { finish(Error('The original project picker request is unconfirmed.', { cause: error }), true); }
    return pending;
  }
  async inspectProjectReturn() {
    const binding=this.projectBinding, root=this.boundRoot, failure=this.returnOpenFailure;
    let observation='unknown', changed=false, listener;
    const sameBinding = value => !!value && Object.keys(binding).every(key=>value[key]===binding[key]);
    const stillOriginal = () => !this.stopped && this.returnOpenUnconfirmed === true && this.returnOpenFailure === failure && this.projectBinding === binding && this.boundRoot === root;
    const readContext = () => this.waitForResult(()=>readProjectContext(this.context,this.contextTimeoutMs),this.contextTimeoutMs,'Original project verification timed out.');
    const readRoots = () => this.waitForResult(()=>readProjectContext({getContext:()=>this.workspace.roots},this.contextTimeoutMs,this.workspace),this.contextTimeoutMs,'Workspace verification timed out.');
    try {
      if (!binding || !root || !stillOriginal() || typeof binding.projectId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(binding.projectId) || typeof this.workspace.onWorkspaceChanged !== 'function') throw Error('Original project identity is unavailable.');
      listener=this.workspace.onWorkspaceChanged(()=>{changed=true;});
      const first=await readContext();if(!stillOriginal() || !sameBinding(first))throw Error('Original project changed.');
      const roots=await readRoots();
      if(!Array.isArray(roots))throw Error('Workspace roots are unavailable.');
      const uris=roots.map(item=>{const value=item?.resource?.toString();if(typeof value!=='string'||!value)throw Error('Workspace root is unavailable.');return value;});
      const second=await readContext();
      if(changed || !stillOriginal() || !sameBinding(second))throw Error('Project changed during inspection.');
      observation=uris.length===1 && uris[0]===root.toString() ? 'matching' : 'different';
    } catch { observation='unknown'; }
    finally { try { listener?.dispose(); } catch { observation='unknown'; } }
    const result={observation,request:'unconfirmed'};
    if(!this.stopped) {
      const label=observation==='matching' ? 'projectReturnMatching' : observation==='different' ? 'projectReturnDifferent' : 'projectReturnUnknown';
      const text=observation==='matching' ? 'The workspace currently matches the original project. The earlier return request remains unconfirmed and was not repeated.' : observation==='different' ? 'The workspace currently differs from the original project. The earlier return request remains unconfirmed and was not repeated.' : 'The current project could not be verified. The earlier return request remains unconfirmed and was not repeated.';
      try { Promise.resolve((observation==='matching'?this.messages.info:this.messages.warn)?.call(this.messages,this.translate(label,text))).catch(()=>{}); } catch {}
    }
    return result;
  }
  registerCommands(registry) {
    registry.registerCommand({ id: 'ynx.workbench.openFolder', label: this.translate('openFolder', 'Open Folder…'), category: 'YNX' }, {
      isEnabled: () => this.canOpenFolder(),
      execute: () => { if (!this.canOpenFolder()) throw Error('The original project window is unavailable.'); const bridge = this.target.webkit?.messageHandlers?.ynxLocalWorkbench; return bridge ? bridge.postMessage({ action: 'open-folder' }) : this.openWindowsFolder(); },
    });
    registry.registerCommand({ id: 'ynx.workbench.returnToProject', label: this.translate('returnToProject', 'Return to Open Project'), category: 'YNX' }, {
      isEnabled: () => !this.stopped && !!this.boundRoot,
      execute: async () => {
        const binding = this.projectBinding, root = this.boundRoot;
        if(this.stopped || !root || !binding) throw Error('The original project window is unavailable.');
        const current = await this.waitForResult(()=>readProjectContext(this.context,this.contextTimeoutMs),this.contextTimeoutMs,'Original project verification timed out.');
        if(this.stopped || this.boundRoot !== root || this.projectBinding !== binding || !current || Object.keys(binding).some(key=>current[key]!==binding[key])) throw Error('The original project changed or is unavailable.');
        if (this.returnOpenUnconfirmed) throw Error('The original project return has no confirmation. The request was not repeated.');
        if (this.returnOpen) return this.returnOpen;
        let dispatched = false;
        const pending = Promise.resolve().then(() => {
          if (this.stopped || this.boundRoot !== root || this.projectBinding !== binding) throw Error('The original project changed or is unavailable.');
          dispatched = true;
          const receipt = this.workspace.open(root, { preserveWindow: true });
          // Theia's WorkspaceService.open currently returns void while it
          // starts an asynchronous open. Do not mistake dispatch for a receipt
          // or repeat a request whose original outcome is not observable.
          if (receipt === undefined) { this.returnOpenUnconfirmed = true; throw Error('The original project return has no confirmation.'); }
          return receipt;
        }).catch(error => {
          // Once the open was invoked, even a thrown or rejected result does
          // not prove it had no effect. Preserve its first failure and never
          // authorize another open from that uncertain receipt.
          if (dispatched) { this.returnOpenUnconfirmed = true; this.returnOpenFailure = error; }
          throw error;
        });
        this.returnOpen = pending;
        try { return await pending; }
        finally { if (this.returnOpen === pending) this.returnOpen = undefined; }
      },
    });
    registry.registerCommand({ id: 'ynx.workbench.inspectProjectReturn', label: this.translate('inspectProjectReturn', 'Check Current Project'), category: 'YNX' }, {
      isEnabled: () => !this.stopped && this.returnOpenUnconfirmed === true && !!this.boundRoot,
      execute: () => this.inspectProjectReturn(),
    });
  }
  onStart() {
    if(this.stopped || this.listener) return Promise.resolve();
    if(this.starting) return this.starting;
    this.contextErrorOwner=undefined;
    const pending=this.initialize();this.starting=pending;
    return pending.finally(()=>{if(this.starting===pending)this.starting=undefined;});
  }
  reportVerificationFailure() {
    if (this.stopped) return;
    const owner = {}; this.contextErrorOwner = owner;
    const retry = this.translate('retryProjectVerification', 'Retry');
    try {
      Promise.resolve(this.messages.error?.(this.translate('workspaceContextUnavailable', 'Could not verify the open project. Check the project before continuing.'), retry))
        .then(choice => {
          if (choice !== retry || this.stopped || this.contextErrorOwner !== owner) return;
          this.contextErrorOwner = undefined;
          return Promise.resolve(this.starting).then(() => { if (!this.stopped) return this.onStart(); });
        }).catch(() => {});
    } catch {}
  }
  async initialize() {
    let context;
    try { context = await readProjectContext(this.context, this.contextTimeoutMs); }
    catch {
      if(this.stopped) return;
      // A transient read failure must not permanently disable project binding.
      try { context = await readProjectContext(this.context, this.contextTimeoutMs); }
      catch (error) {
        retryWhenProjectContextAvailable(this,error,()=>Promise.resolve(this.starting).catch(()=>{}).then(()=>{if(!this.stopped)return this.onStart();}));
        this.reportVerificationFailure();
        return;
      }
    }
    if (this.stopped) return;
    if (context?.mode === 'hosted' || context?.mode === 'core') return;
    if (context?.mode !== 'local') { this.reportVerificationFailure(); return; }
    if (typeof context.workspace !== 'string') { this.reportVerificationFailure(); return; }
    // The backend, which knows its actual OS, converts the bound filesystem
    // path. A Windows drive or UNC path is not a POSIX absolute path and must
    // not be interpreted by the browser's platform-dependent path library.
    let boundRoot;
    if (context.workspaceUri !== undefined) {
      if (typeof context.workspaceUri !== 'string') { this.reportVerificationFailure(); return; }
      let parsed; try { parsed = new URI(context.workspaceUri); } catch { this.reportVerificationFailure(); return; }
      if (parsed.scheme !== 'file' || parsed.query || parsed.fragment || !parsed.path.isAbsolute) { this.reportVerificationFailure(); return; }
      boundRoot = parsed;
    } else {
      if (!context.workspace.startsWith('/')) { this.reportVerificationFailure(); return; }
      boundRoot = URI.fromComponents({ scheme: 'file', path: context.workspace });
    }
    const binding={mode:context.mode,platform:context.platform,workspace:context.workspace,workspaceUri:context.workspaceUri,projectId:context.projectId};
    let checkSequence = 0;
    const check = async (allowRetry = true) => {
      const sequence = ++checkSequence;
      let roots, rootUris;
      try {
        roots = await readProjectContext({ getContext: () => this.workspace.roots }, this.contextTimeoutMs, this.workspace);
        if (!Array.isArray(roots)) throw Error('Workspace root response is invalid.');
        rootUris = roots.map(root => { if (!root?.resource || typeof root.resource.toString !== 'function') throw Error('Workspace root response is invalid.'); const uri = root.resource.toString(); if (typeof uri !== 'string' || !uri) throw Error('Workspace root response is invalid.'); return uri; });
      }
      catch (error) {
        if (this.stopped || sequence !== checkSequence) return;
        if (allowRetry) return check(false);
        retryWhenProjectContextAvailable(this,error,()=>{if(!this.stopped && sequence===checkSequence)return check();});
        const retry = this.translate('retryProjectVerification', 'Retry');
        try {
          Promise.resolve(this.messages.error?.(this.translate('workspaceContextUnavailable', 'Could not verify the open project. Check the project before continuing.'), retry))
            .then(choice => { if (choice === retry && !this.stopped && sequence === checkSequence) return check(); })
            .catch(() => {});
        } catch {}
        return;
      }
      if (this.stopped || sequence !== checkSequence) return;
      const signature = JSON.stringify(rootUris);
      const mismatched = rootUris.length !== 1 || rootUris[0] !== this.boundRoot.toString();
      if (!mismatched) { this.lastWarning = undefined; this.warningOwner = undefined; return; }
      if (this.lastWarning === signature) { if (this.warningOwner) this.warningOwner.sequence = sequence; return; }
      this.lastWarning = signature;
      const owner = { sequence }; this.warningOwner = owner;
      const native = this.canOpenFolder();
      const openLabel = this.translate('openFolder', 'Open Folder…'), returnLabel = this.translate('returnToProject', 'Return to Open Project');
      let choice;
      try {
        choice = await this.messages.warn(this.translate('workspaceMismatch', 'The displayed workspace does not match this window’s connected project. Use Open Folder to open another project, or return to the open project.'),
          ...(native ? [openLabel] : []), returnLabel);
      } catch (error) {
        // A failed notification was not presented. Permit the same mismatch
        // to be reported again without disturbing a newer project's prompt.
        if(this.warningOwner===owner) {
          this.warningOwner=undefined; this.lastWarning=undefined;
          if(allowRetry && !this.stopped) void check(false).catch(()=>{});
        }
        throw error;
      }
      if (this.stopped || this.warningOwner !== owner || owner.sequence !== checkSequence) return;
      try {
        if (choice === openLabel) await this.commands.executeCommand('ynx.workbench.openFolder');
        else if (choice === returnLabel) await this.commands.executeCommand('ynx.workbench.returnToProject');
      } catch (error) {
        if(!this.stopped && this.warningOwner===owner && owner.sequence===checkSequence) {
          this.warningOwner=undefined;this.lastWarning=undefined;
          const failure=this.returnOpenFailure, originalBinding=this.projectBinding;
          const inspect=this.translate('inspectProjectReturn', 'Check Current Project');
          try {
            Promise.resolve(this.messages.error?.(this.translate('workspaceRecoveryUnconfirmed', 'Could not confirm the project change. Check the open project before retrying.'), ...(this.returnOpenUnconfirmed ? [inspect] : [])))
              .then(choice=>{if(choice===inspect && !this.stopped && this.returnOpenUnconfirmed && this.returnOpenFailure===failure && this.projectBinding===originalBinding)return this.commands.executeCommand('ynx.workbench.inspectProjectReturn');}).catch(()=>{});
          } catch {}
        }
        throw error;
      }
    };
    try { await this.waitForWorkspaceReady(); }
    catch { this.reportVerificationFailure(); return; }
    if (this.stopped) return;
    let current;
    try { current=await this.waitForResult(()=>readProjectContext(this.context,this.contextTimeoutMs),this.contextTimeoutMs,'Project context timed out.'); }
    catch (error) {
      retryWhenProjectContextAvailable(this,error,()=>Promise.resolve(this.starting).catch(()=>{}).then(()=>{if(!this.stopped)return this.onStart();}));
      this.reportVerificationFailure();return;
    }
    if(this.stopped)return;
    if(!current || Object.keys(binding).some(key=>current[key]!==binding[key])) { this.reportVerificationFailure();return; }
    this.boundRoot = boundRoot; this.projectBinding = binding; this.windowsNative = binding.platform === 'win32';
    this.listener = this.workspace.onWorkspaceChanged(() => check().catch(() => {}));
    // A recovery choice must not hold the application startup/loading overlay.
    void check().catch(() => {});
  }
  onStop() { this.stopped = true; for(const cancel of this.readyWaiters)cancel(); this.cancelPicker?.(); this.contextErrorOwner = undefined; this.warningOwner = undefined; this.listener?.dispose(); }
}
module.exports = { LocalWorkspaceContext };
