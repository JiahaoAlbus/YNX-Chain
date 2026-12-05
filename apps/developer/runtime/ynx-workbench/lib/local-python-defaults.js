const CLT = '/Library/Developer/CommandLineTools/';
const KEY = 'python.defaultInterpreterPath';
const { readProjectContext, retryWhenProjectContextAvailable } = require('./bounded-project-context');
class LocalPythonDefaults {
  constructor(contextApi, schema, options = {}) { this.contextApi = contextApi; this.schema = schema; this.stopped = false; this.contextTimeoutMs = options.contextTimeoutMs ?? 1000; }
  initialize() {
    if (this.stopped) return Promise.resolve();
    if (this.initialization) return this.initialization;
    const current = this.initializeOnce().then(result => {
      if (result === false && this.initialization === current) this.initialization = undefined;
    });
    this.initialization = current;
    return this.initialization;
  }
  // Theia starts contributions after initialization. Retry a context outage
  // once at that real lifecycle boundary without failing application startup.
  onStart() { return this.initialize(); }
  readContext(pendingContexts) { return readProjectContext({ getContext: () => {
    const pending = Promise.resolve(this.contextApi.getContext()); pendingContexts.push(pending); return pending;
  } }, this.contextTimeoutMs, this.contextApi); }
  async initializeOnce() {
    let context; const pendingContexts = [];
    try { context = await this.readContext(pendingContexts); }
    catch {
      if (this.stopped) return;
      try { context = await this.readContext(pendingContexts); } catch (error) {
        retryWhenProjectContextAvailable(this,error,()=>Promise.resolve(this.initialization).catch(()=>{}).then(()=>{if(!this.stopped)return this.initialize();}));
        // Late replies are only a signal that the backend may be ready. The
        // interpreter must come from a new query of the current project.
        for (const pending of pendingContexts) void pending.then(() => {
          if (this.stopped) return;
          return Promise.resolve(this.initialization).catch(() => {}).then(() => {
            if (!this.stopped) return this.initialize();
          });
        }).catch(() => {});
        return false;
      }
    }
    if (this.stopped || !context) return;
    const path = context.pythonDefault;
    if (context.mode !== 'local' || typeof path !== 'string' || !path.startsWith(CLT) || path.includes('\0') || path.split('/').includes('..')) return;
    // Default scope only. User/workspace settings and the Python extension's
    // persisted interpreter selection retain their existing precedence.
    const schema = this.schema;
    if (!(schema.defaultOverrides instanceof Map) || typeof schema.getDefaultValue !== 'function' || typeof schema.changeFor !== 'function' || typeof schema.defaultValueChangedEmitter?.fire !== 'function') throw Error('Review the Python default cleanup contract.');
    const binding = { mode: context.mode, platform: context.platform, workspace: context.workspace, workspaceUri: context.workspaceUri, projectId: context.projectId, pythonDefault: path };
    let current; const priorQueries = pendingContexts.length;
    try { current = await this.readContext(pendingContexts); }
    catch (error) {
      retryWhenProjectContextAvailable(this,error,()=>Promise.resolve(this.initialization).catch(()=>{}).then(()=>{if(!this.stopped)return this.initialize();}));
      if (pendingContexts.length > priorQueries) void pendingContexts.at(-1).then(() => {
        if (!this.stopped) return Promise.resolve(this.initialization).catch(()=>{}).then(()=>{if(!this.stopped)return this.initialize();});
      }).catch(()=>{});
      return false;
    }
    if (this.stopped) return;
    if (!current || Object.keys(binding).some(key => current[key] !== binding[key])) {
      // Retry a changed local project once after this initialization retires.
      // An unstable context cannot create an unbounded retry loop.
      if (current?.mode === 'local' && !this.contextChangeRetry) {
        this.contextChangeRetry = true;
        void Promise.resolve(this.initialization).catch(()=>{}).then(()=>{if(!this.stopped)return this.initialize();}).catch(()=>{});
      }
      return false;
    }
    this.contextChangeRetry = false;
    const before = new Set([...(schema.defaultOverrides.get(KEY)?.values() || [])].flat());
    schema.registerOverride(KEY, undefined, path);
    const overrides = schema.defaultOverrides.get(KEY);
    const matches = [...(overrides?.entries() || [])].flatMap(([scope, values]) => values.filter(entry => !before.has(entry) && entry[1] === path).map(entry => ({scope,entry})));
    if (matches.length !== 1) throw Error('The Python default registration cannot be identified.');
    const {scope,entry} = matches[0]; let disposed = false;
    const registration = {dispose() {
      if (disposed) return; disposed = true;
      const current = schema.defaultOverrides.get(KEY), values = current?.get(scope), index = values?.indexOf(entry) ?? -1;
      if (index < 0) return;
      const oldValue = schema.getDefaultValue(KEY, undefined);
      values.splice(index, 1); if (!values.length) current.delete(scope); if (!current.size) schema.defaultOverrides.delete(KEY);
      const newValue = schema.getDefaultValue(KEY, undefined);
      if (oldValue !== newValue) schema.defaultValueChangedEmitter.fire(schema.changeFor(KEY, undefined, current, oldValue, newValue));
    }};
    if (this.stopped) registration.dispose(); else this.registration = registration;
  }
  onStop() { this.stopped = true; const registration = this.registration; this.registration = undefined; registration?.dispose(); }
}
module.exports = { LocalPythonDefaults };
