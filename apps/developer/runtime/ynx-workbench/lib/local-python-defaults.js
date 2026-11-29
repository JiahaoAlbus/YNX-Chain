const CLT = '/Library/Developer/CommandLineTools/';
const KEY = 'python.defaultInterpreterPath';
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
  readContext() {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Python project context timed out.')), this.contextTimeoutMs);
      let result;
      try { result = this.contextApi.getContext(); } catch (error) { clearTimeout(timer); reject(error); return; }
      Promise.resolve(result).then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
    });
  }
  async initializeOnce() {
    let context;
    try { context = await this.readContext(); }
    catch {
      if (this.stopped) return;
      try { context = await this.readContext(); } catch { return false; }
    }
    if (this.stopped || !context) return;
    const path = context.pythonDefault;
    if (context.mode !== 'local' || typeof path !== 'string' || !path.startsWith(CLT) || path.includes('\0') || path.split('/').includes('..')) return;
    // Default scope only. User/workspace settings and the Python extension's
    // persisted interpreter selection retain their existing precedence.
    const schema = this.schema;
    if (!(schema.defaultOverrides instanceof Map) || typeof schema.getDefaultValue !== 'function' || typeof schema.changeFor !== 'function' || typeof schema.defaultValueChangedEmitter?.fire !== 'function') throw Error('Review the Python default cleanup contract.');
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
