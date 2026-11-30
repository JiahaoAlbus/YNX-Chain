'use strict';
const SHELL_ARGS_PREFERENCE = 'terminal.integrated.shellArgs.osx';
const SHELL_PREFERENCE = 'terminal.integrated.shell.osx';
const QUIET_BASH_ARGS = Object.freeze(['--noprofile', '--norc']);
const { readProjectContext, retryWhenProjectContextAvailable } = require('./bounded-project-context');
const readinessSources = new WeakMap();
function observeReadiness(source) { const value = source.ready; if (value && (typeof value === 'object' || typeof value === 'function')) readinessSources.set(source, value); return value; }

function ownRegistration(schema, args, nativeRegistration) {
  const overrides = schema.defaultOverrides.get(SHELL_ARGS_PREFERENCE);
  const matches = [...overrides].flatMap(([scope, values]) => values.filter(entry => entry[1] === args).map(entry => ({ scope, values, entry })));
  if (matches.length !== 1) throw Error('The retained terminal default registration cannot be identified.');
  const { scope, entry } = matches[0], id = entry[0];
  let disposed = false;
  return { dispose() {
    if (disposed) return; disposed = true;
    const current = schema.defaultOverrides.get(SHELL_ARGS_PREFERENCE), values = current?.get(scope);
    const index = values?.indexOf(entry) ?? -1;
    if (index < 0) return;
    if (entry[0] !== id || entry[1] !== args) throw Error('The owned terminal default registration changed.');
    const oldValue = schema.getDefaultValue(SHELL_ARGS_PREFERENCE, undefined);
    // Theia 1.76 removeOverride tests `if (index)`, missing index zero; its
    // registerOverride also reuses ids. Never dispose a different same-id entry.
    // A retained native disposable is deliberately held without invoking that
    // buggy remover; this exact captured tuple is the only removable record.
    void nativeRegistration;
    values.splice(index, 1);
    if (!values.length) current.delete(scope);
    if (!current.size) schema.defaultOverrides.delete(SHELL_ARGS_PREFERENCE);
    const newValue = schema.getDefaultValue(SHELL_ARGS_PREFERENCE, undefined);
    const equal = oldValue === newValue || Array.isArray(oldValue) && Array.isArray(newValue)
      && oldValue.length === newValue.length && oldValue.every((value, i) => value === newValue[i]);
    if (!equal) schema.defaultValueChangedEmitter.fire(schema.changeFor(SHELL_ARGS_PREFERENCE, undefined, current, oldValue, newValue));
  } };
}

function installShellAdapter(prototype, owner) {
  if (!prototype || typeof prototype.createTerminal !== 'function') throw Error('Review the retained terminal creation contract.');
  const original=prototype.createTerminal, active=new WeakMap();
  const wrapped=async function (...args) {
    const widget=this;let entry=active.get(widget);
    if(entry && widget.shellTerminalServer!==entry.proxy)throw Error('Original terminal creation owner changed.');
    const server=entry?.server || widget.shellTerminalServer;
    if (!server || typeof server.create !== 'function') return original.apply(widget,args);
    if(!entry) {
    const proxy=new Proxy(server,{get(target,key) {
      if(key!=='create') {const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}
      return request => {
        if(owner.stopped)throw Error('Local terminal defaults stopped before the original terminal was created.');
        if(!owner.shouldAdapt())return target.create(request);
        const inspection=owner.preferences?.inspect(SHELL_ARGS_PREFERENCE), explicit=inspection &&
          ['globalValue','workspaceValue','workspaceFolderValue','sessionValue'].some(scope=>inspection[scope]!==undefined);
        const ownDefault=owner.schema.getDefaultValue(SHELL_ARGS_PREFERENCE,undefined)===owner.args;
        const defaults=Array.isArray(request?.args) && request.args.length===owner.args?.length && request.args.every((value,index)=>value===owner.args[index]);
        // An omitted shell is resolved by the backend from THEIA_SHELL/SHELL;
        // it cannot be assumed to be Bash by the frontend.
        const otherShell=request?.shell!=='/bin/bash';
        // Only replace our own inherited Bash arguments. A profile, user or
        // workspace that supplied arguments owns them, even an empty array.
        if (!owner.stopped && !request?.isPseudo && ownDefault && !explicit && widget.options?.shellArgs===undefined && otherShell && defaults)
          request={...request,args:[...owner.originalArgs]};
        return target.create(request);
      };
    }});
    entry={server,proxy,count:0};active.set(widget,entry);widget.shellTerminalServer=proxy;
    }
    entry.count++;
    try { return await original.apply(widget,args); }
    finally { if(!--entry.count) {active.delete(widget);if(widget.shellTerminalServer===entry.proxy)widget.shellTerminalServer=entry.server;} }
  };
  prototype.createTerminal=wrapped;
  return {dispose(){if(prototype.createTerminal===wrapped)prototype.createTerminal=original;}};
}

class LocalTerminalDefaults {
  constructor(contextApi, preferenceSchemaService, options = {}) {
    this.contextApi = contextApi; this.schema = preferenceSchemaService;
    this.stopped = false; this.contextTimeoutMs = options.contextTimeoutMs ?? 1000;
    this.readinessHooks = new WeakSet();
    this.preferences=options.preferences;this.terminalPrototype=options.terminalPrototype;this.shouldAdapt=options.shouldAdapt || (()=>true);
  }
  initialize() {
    if (this.stopped) return Promise.resolve();
    if (this.initialization) return this.initialization;
    const current = this.initializeOnce().then(result => { if (result === false && this.initialization === current) this.initialization = undefined; });
    this.initialization = current; return current;
  }
  onStart() { return this.initialize(); }
  retryWhenReady(source, observed, error) {
    if (this.stopped) return;
    if (observed === undefined && error?.code === 'PROJECT_CONTEXT_PENDING_LIMIT') {
      observed = readinessSources.get(source);
      if (observed === undefined) {
        retryWhenProjectContextAvailable(this,error,()=>Promise.resolve(this.initialization).catch(()=>{}).then(()=>{if(!this.stopped)return this.initialize();}));
        return;
      }
    }
    else if (observed === undefined) { try { observed = observeReadiness(source); } catch { return; } }
    if (observed === undefined) return;
    const pending = Promise.resolve(observed); if (this.readinessHooks.has(pending)) return;
    this.readinessHooks.add(pending);
    void pending.then(() => {
      this.readinessHooks.delete(pending); if (this.stopped) return;
      return Promise.resolve(this.initialization).catch(() => {}).then(() => { if (!this.stopped) return this.initialize(); });
    }, () => { this.readinessHooks.delete(pending); }).catch(() => {});
  }
  async initializeOnce() {
    let context; const pendingContexts = [];
    const query = () => readProjectContext({ getContext: () => {
      const pending = Promise.resolve(this.contextApi.getContext()); pendingContexts.push(pending); return pending;
    } }, this.contextTimeoutMs, this.contextApi);
    try { context = await query(); }
    catch {
      if (this.stopped) return;
      try { context = await query(); } catch (error) {
        retryWhenProjectContextAvailable(this,error,()=>Promise.resolve(this.initialization).catch(()=>{}).then(()=>{if(!this.stopped)return this.initialize();}));
        // A timed-out context query can still establish that the backend is
        // responsive later. Never use its stale value: retry initialization,
        // which queries and verifies the current project again.
        for (const pending of pendingContexts) void pending.then(() => {
          if (this.stopped) return;
          return Promise.resolve(this.initialization).catch(() => {}).then(() => {
            if (!this.stopped) return this.initialize();
          });
        }).catch(() => {});
        return false;
      }
    }
    if (this.stopped || context?.mode !== 'local') return;
    const binding = { mode: context.mode, platform: context.platform, workspace: context.workspace, projectId: context.projectId };
    let schemaReady;
    try { await readProjectContext({getContext:()=>schemaReady=observeReadiness(this.schema)},this.contextTimeoutMs,this.schema); }
    catch (error) {
      // A delayed schema must not hold workbench startup. Once the same
      // readiness promise settles, retry the original local initialization.
      this.retryWhenReady(this.schema,schemaReady,error);
      return false;
    }
    if (this.preferences) {
      let preferencesReady;
      try { await readProjectContext({getContext:()=>preferencesReady=observeReadiness(this.preferences)},this.contextTimeoutMs,this.preferences); }
      catch (error) {
        // Preference providers can wait on an unavailable workspace. Do not
        // hold frontend startup, but recheck the same read-only readiness
        // when it eventually settles; never install after this owner stops.
        this.retryWhenReady(this.preferences,preferencesReady,error);
        return false;
      }
    }
    if (this.stopped) return;
    let current;
    try { current = await readProjectContext(this.contextApi, this.contextTimeoutMs); } catch (error) {
      retryWhenProjectContextAvailable(this,error,()=>Promise.resolve(this.initialization).catch(()=>{}).then(()=>{if(!this.stopped)return this.initialize();}));return false;
    }
    if (this.stopped || !current || Object.keys(binding).some(key => current[key] !== binding[key])) return false;
    if (!(this.schema.defaultOverrides instanceof Map) || typeof this.schema.getDefaultValue !== 'function'
      || typeof this.schema.changeFor !== 'function' || typeof this.schema.defaultValueChangedEmitter?.fire !== 'function') throw Error('Review the retained terminal default cleanup contract.');
    // Default scope only. User/workspace/folder/session settings remain
    // authoritative, and no settings file or shell initialization is read.
    this.args=Object.freeze([...QUIET_BASH_ARGS]);
    const original=this.schema.getDefaultValue(SHELL_ARGS_PREFERENCE,undefined);
    this.originalArgs=Array.isArray(original)?Object.freeze([...original]):Object.freeze([]);
    const update=()=>{
      if(this.stopped || this.registrationUnknown)return;
      const shell=this.preferences?.get(SHELL_PREFERENCE);
      if(shell && shell!=='/bin/bash') {const registration=this.registration;this.registration=undefined;registration?.dispose();return;}
      if(this.registration)return;
      const previous=this.schema.getDefaultValue(SHELL_ARGS_PREFERENCE,undefined);
      this.originalArgs=Array.isArray(previous)?Object.freeze([...previous]):Object.freeze([]);
      let registration;
      try {
        const nativeRegistration=this.schema.registerOverride(SHELL_ARGS_PREFERENCE,undefined,this.args);
        registration=ownRegistration(this.schema,this.args,nativeRegistration);
      } catch(error) { this.registrationUnknown=error || Error('Terminal default registration is unconfirmed.');throw error; }
      // Default-change listeners can synchronously stop this contribution.
      if(this.stopped)registration.dispose();else this.registration=registration;
    };
    try {
      if(this.terminalPrototype && this.preferences)this.adapter=installShellAdapter(this.terminalPrototype,this);
      if(this.preferences?.onPreferenceChanged)this.preferenceListener=this.preferences.onPreferenceChanged(event=>{if(event.preferenceName===SHELL_PREFERENCE)update();});
      update();
    } catch(error) {
      // A registration can have taken effect before throwing. Preserve its
      // adapter and original error; never dispatch a second registration.
      if(!this.registrationUnknown) {
        this.preferenceListener?.dispose();this.preferenceListener=undefined;
        this.adapter?.dispose();this.adapter=undefined;
      }
      throw error;
    }
  }
  onStop() {
    this.stopped = true;
    this.preferenceListener?.dispose();this.adapter?.dispose();
    const registration = this.registration; this.registration = undefined;
    registration?.dispose();
  }
}
module.exports = { LocalTerminalDefaults, SHELL_ARGS_PREFERENCE, SHELL_PREFERENCE, QUIET_BASH_ARGS, installShellAdapter };
