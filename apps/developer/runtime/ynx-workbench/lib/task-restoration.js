// Restore task handles before native commands inspect the plugin API snapshot.
// Keep this adapter in the owned source/bundle pipeline, never in node_modules.
const COMMAND = 'ynx.workbench.awaitTaskRestoration';
// DTO object key order can differ between watcher and snapshot serialization.
// Array order and every JSON value remain significant to the original task.
const stableJson = value => JSON.stringify(value, (_key, item) => {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  const sorted=Object.create(null);for(const key of Object.keys(item).sort())sorted[key]=item[key];return sorted;
});
function createTaskRestoration(options = {}) {
  const records = new Map(), installed = new WeakSet(), proxySessions = new WeakMap();
  const waitTimeoutMs = options.waitTimeoutMs ?? 15000;
  let generation = 0, pendingWait;
  function installOn(prototype, rpcPrototype) {
    if (installed.has(prototype)) return;
    if (!installed.has(rpcPrototype)) {
      const getProxy = rpcPrototype.getProxy;
      rpcPrototype.getProxy = function (identifier) {
        const proxy = getProxy.call(this, identifier);
        proxySessions.set(proxy, { rpc: this, id: identifier.id });
        return proxy;
      };
      installed.add(rpcPrototype);
    }
    installed.add(prototype);
    const query = prototype.$taskExecutions, dispose = prototype.dispose;
    prototype.$taskExecutions = function (...args) {
      if (records.has(this)) {
        const host=this, record=records.get(host);
        return record.ready.then(async()=>{
          if(!record.live || records.get(host)!==record)throw Error('Task restoration session changed. Reload the window before retrying.');
          const snapshot=await Promise.race([Promise.resolve().then(()=>query.apply(host,args)),record.retired]);
          if(!record.live || records.get(host)!==record)throw Error('Task restoration session changed. Reload the window before retrying.');
          return snapshot;
        });
      }
      const host = this, proxy = host.proxy, session = proxySessions.get(proxy);
      let retire;
      const retired = new Promise((_, reject) => { retire = reject; });
      void retired.catch(() => {});
      const record = { proxy, retired, events: [], known: new Set(), identities: new Map(), ended: new Set(), started: new Map(), processStarted: new Map(), processEnded: new Map(), knownGoProcessEnds: new Map(), observedGoEnds: new Map(), earlyProcessEnds: new Map(), earlyTaskEnds: new Set(), earlyTaskEvidence: new Map(), rawProcessEnds: new Map(), rawTaskEnds: new Map(), live: true, hydrated: false, failed: false, liveTail: Promise.resolve() };
      records.set(host, record); generation++;
      // The framework's plugin bridge strips the backend configuration from
      // process-exit events. Capture it while still on the original watcher;
      // only Go's backend-generated per-execution UUID can bind a late start.
      const captureExit = (target, event) => {
        if (!record.live || !Number.isSafeInteger(event?.taskId) || event.code === undefined) return;
        let identity;
        try {
          const c = event.config;
          if (c?.type === 'ynx-go' && c._source === 'YNX Go' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(c.__ynxGoExecution || '')) identity = stableJson(host.fromTaskConfiguration(c));
        } catch {}
        if (target.has(event.taskId)) target.set(event.taskId, null);
        else target.set(event.taskId, { code: event.code, processId: event.processId, terminalId: event.terminalId, identity });
      };
      const exitEvidence = host.taskWatcher?.onDidEndTaskProcess?.(event => captureExit(record.rawProcessEnds, event));
      const taskExitEvidence = host.taskWatcher?.onTaskExit?.(event => captureExit(record.rawTaskEnds, event));
      const fail = error => { if (!record.failed) { record.failed = true; record.error = error; } };
      const current = () => { if (!record.live || records.get(host) !== record) throw Error('Task restoration session changed. Reload the window before retrying.'); };
      record.retire = () => {
        record.live = false;
        fail(Error('Task restoration session changed. Reload the window before retrying.'));
        retire(record.error);
        let failed = false, firstFailure;
        for (const observer of [exitEvidence, taskExitEvidence]) {
          try { observer?.dispose(); }
          catch (error) { if (!failed) { failed = true; firstFailure = error; } }
        }
        if (failed) throw firstFailure;
      };
      const confirmIdentity = execution => {
        const identity=stableJson(execution.task);
        if(typeof identity!=='string')throw Error('Original task identity is unavailable. Reload the window before retrying.');
        const early=record.earlyProcessEnds.get(execution.id);
        if(early && (!early.identity || early.identity!==identity))throw Error('Original task process identity is unresolved. Reload the window before retrying.');
        if(early && record.earlyTaskEvidence.has(execution.id) && !matchingExit(early,record.earlyTaskEvidence.get(execution.id)))
          throw Error('Original task process identity is unresolved. Reload the window before retrying.');
        if(record.identities.has(execution.id) && record.identities.get(execution.id)!==identity)throw Error('Conflicting identity for the original task. Reload the window before retrying.');
        record.identities.set(execution.id,identity);
      };
      const matchingExit = (early, taskExit) => !!(early?.identity && taskExit && taskExit.identity === early.identity && taskExit.code === early.values[0] &&
        Number.isSafeInteger(taskExit.processId) && taskExit.processId >= 0 && taskExit.processId === early.processId &&
        Number.isSafeInteger(taskExit.terminalId) && taskExit.terminalId >= 0 && taskExit.terminalId === early.terminalId);
      const deliverObservedExit = async (id, early) => {
        const observed={id,task:JSON.parse(early.identity)};confirmIdentity(observed);
        const receipt=await Promise.race([proxy.$ynxDeliverObservedGoExit(observed,early.values[0]),retired]);current();
        if(receipt?.execution!==observed.task.__ynxGoExecution)throw Error('Original Go task exit acknowledgement is unresolved.');
        record.observedGoEnds.set(id,{identity:early.identity,code:early.values[0],processId:early.processId,terminalId:early.terminalId});
        record.earlyProcessEnds.delete(id);record.earlyTaskEnds.delete(id);record.earlyTaskEvidence.delete(id);
        record.processEnded.set(id,stableJson(early.values));record.ended.add(id);
      };
      const deliver = async (key, values) => {
        current();
        let completedGo;
        const execution = key === '$onDidStartTask' ? values[0] : key === '$onDidStartTaskProcess' ? values[1] : undefined;
        const id = execution ? execution.id : key === '$onDidEndTask' ? values[0] : values[1];
        const raw = key === '$onDidEndTaskProcess' ? record.rawProcessEnds.get(id) : undefined;
        if (key === '$onDidEndTaskProcess') record.rawProcessEnds.delete(id);
        if (key === '$onDidEndTaskProcess' && record.known.has(id) && raw?.identity &&
            (raw.identity !== record.identities.get(id) || raw.code !== values[0]))
          throw Error('Original task process identity is unresolved. Reload the window before retrying.');
        if (key === '$onDidEndTaskProcess' && !record.known.has(id) && record.ended.has(id) && record.observedGoEnds.has(id)) {
          const observed=record.observedGoEnds.get(id);
          if (!record.earlyTaskEnds.has(id) && raw && raw.identity === observed.identity && raw.code === observed.code &&
              values[0] === observed.code && raw.processId === observed.processId && raw.terminalId === observed.terminalId) return;
          // A different or unattributable exit after completion may belong to
          // a reused numeric task ID. It cannot be delivered or discarded.
          record.earlyProcessEnds.set(id,{values,identity:undefined});record.earlyTaskEnds.add(id);record.earlyTaskEvidence.set(id,{ambiguous:true});return;
        }
        if (key === '$onDidEndTaskProcess' && !record.known.has(id) && record.ended.has(id) && record.earlyTaskEnds.has(id)) {
          const previous=record.earlyProcessEnds.get(id);
          const early=previous ? {values,identity:undefined} : {values,identity:raw && raw.code===values[0] ? raw.identity : undefined,processId:raw?.processId,terminalId:raw?.terminalId};
          record.earlyProcessEnds.set(id,early);
          if(matchingExit(early,record.earlyTaskEvidence.get(id))) await deliverObservedExit(id,early);
          return;
        }
        if (key === '$onDidEndTask') {
          const taskExit=record.rawTaskEnds.get(id);record.rawTaskEnds.delete(id);
          const knownProcess=record.knownGoProcessEnds.get(id);
          if (record.known.has(id) && knownProcess && taskExit &&
              (taskExit.identity && taskExit.identity !== knownProcess.identity || taskExit.code !== knownProcess.values[0] ||
               Number.isSafeInteger(taskExit.processId) && taskExit.processId !== knownProcess.processId ||
               Number.isSafeInteger(taskExit.terminalId) && taskExit.terminalId !== knownProcess.terminalId))
            throw Error('Original task process identity is unresolved. Reload the window before retrying.');
          if (record.known.has(id) && matchingExit(knownProcess,taskExit)) completedGo=knownProcess;
          const observed=record.observedGoEnds.get(id);
          // A duplicate can be ignored only when every piece of the original
          // backend evidence matches the already acknowledged execution.
          if (!record.known.has(id) && record.ended.has(id) && !record.earlyTaskEnds.has(id) && !record.earlyProcessEnds.has(id) && observed && taskExit &&
              taskExit.identity === observed.identity && taskExit.code === observed.code &&
              taskExit.processId === observed.processId && taskExit.terminalId === observed.terminalId) return;
          // A second bare numeric event cannot resolve the identity of a
          // previously unidentified process exit. Keep both until the
          // original task configuration can be matched.
          if (!record.known.has(id) && record.earlyProcessEnds.has(id)) {
            const early=record.earlyProcessEnds.get(id);
            if (record.earlyTaskEnds.has(id)) { record.earlyTaskEvidence.set(id,{ ambiguous:true }); return; }
            if (!matchingExit(early,taskExit)) {
              record.earlyTaskEnds.add(id);
              // A bare task-end notification may be reconciled by a later
              // identified start. Contradictory details must never be erased
              // by that start or by a second end with the same numeric ID.
              if (taskExit) record.earlyTaskEvidence.set(id,taskExit);
              return;
            }
            // The plugin host validates any existing handle and delivers both
            // original events in one RPC, so ID reuse cannot target another task.
            await deliverObservedExit(id,early);return;
          }
          if (!record.known.has(id)) {
            if (record.earlyTaskEnds.has(id)) record.earlyTaskEvidence.set(id,{ ambiguous:true });
            else { record.earlyTaskEnds.add(id); record.earlyTaskEvidence.set(id,taskExit || null); }
          }
          record.ended.add(id); record.earlyProcessEnds.delete(id);
        }
        // Keep ended identities for the original session so a delayed start
        // cannot recreate an execution which the backend already retired.
        if (execution && record.ended.has(id)) {
          if (record.identities.has(id)) confirmIdentity(execution);
          return;
        }
        if (!execution && !record.known.has(id)) {
          if (key === '$onDidEndTaskProcess' && !record.ended.has(id)) {
            const previous=record.earlyProcessEnds.get(id);
            if(previous)record.earlyProcessEnds.set(id,{values,identity:undefined});
            else record.earlyProcessEnds.set(id,{values,identity:raw && raw.code===values[0] ? raw.identity : undefined,processId:raw?.processId,terminalId:raw?.terminalId});
          }
          return;
        }
        if (execution) confirmIdentity(execution);
        if (key === '$onDidStartTaskProcess' && record.processEnded.has(id)) return;
        const seen = key === '$onDidStartTask' ? record.started : key === '$onDidStartTaskProcess' ? record.processStarted : key === '$onDidEndTaskProcess' ? record.processEnded : undefined;
        const signature = seen && stableJson(values);
        if (seen?.has(id)) {
          if (seen.get(id)!==signature) throw Error('Conflicting events for the original task. Reload the window before retrying.');
          return;
        }
        await Promise.race([session.rpc.rpc.sendRequest(key,[session.id,...values]),record.retired]);current();
        if (execution) record.known.add(id);
        if (seen) seen.set(id,signature);
        if (key === '$onDidEndTaskProcess' && raw && raw.identity && raw.identity === record.identities.get(id) && raw.code === values[0])
          record.knownGoProcessEnds.set(id,{values,identity:raw.identity,processId:raw.processId,terminalId:raw.terminalId});
        if (key === '$onDidEndTask') {
          record.known.delete(id);record.knownGoProcessEnds.delete(id);
          if (completedGo) record.observedGoEnds.set(id,{identity:completedGo.identity,code:completedGo.values[0],processId:completedGo.processId,terminalId:completedGo.terminalId});
        }
        if (execution && record.earlyProcessEnds.has(id)) {
          const early=record.earlyProcessEnds.get(id);record.earlyProcessEnds.delete(id);
          await deliver('$onDidEndTaskProcess',early.values);
          if(record.earlyTaskEnds.delete(id))await deliver('$onDidEndTask',[id]);
        }
      };
      record.refresh = async () => {
        try {
          // Classify the snapshot only after notifications already queued by
          // the original session have finished and their exits are recorded.
          for (;;) {
            const tail=record.liveTail;await Promise.race([tail,retired]);current();
            if(record.liveTail===tail)break;
          }
          // After the first barrier, an ID already retired before this query
          // might have been reused. The initial hydration still has its own
          // stale-snapshot ambiguity and is not proof of identity here.
          const endedBeforeQuery=record.initialBarrierComplete ? new Set(record.ended) : new Set();
          const snapshot=await Promise.race([Promise.resolve(query.call(host)),retired]);current();
          if(!Array.isArray(snapshot))throw Error('Task restoration did not return a running-task snapshot.');
          const pending=record.liveTail.then(async()=>{
            current();const additions=[],adding=new Set();
            for(const value of snapshot){
              if(record.ended.has(value.id)) {
                if(record.identities.has(value.id))confirmIdentity(value);
                if(endedBeforeQuery.has(value.id))throw Error('Original task identity is unresolved. Reload the window before retrying.');
                continue;
              }
              confirmIdentity(value);
              if(!record.known.has(value.id)&&!adding.has(value.id)){additions.push(value);adding.add(value.id);}
            }
            if(additions.length){
              await Promise.race([proxy.$initLoadedTasks(additions),retired]);current();
              for(const value of additions){
                record.known.add(value.id);
                const early=record.earlyProcessEnds.get(value.id);
                if(early){record.earlyProcessEnds.delete(value.id);await deliver('$onDidEndTaskProcess',early.values);if(record.earlyTaskEnds.delete(value.id))await deliver('$onDidEndTask',[value.id]);}
              }
            }
          }).catch(error=>{fail(error);throw record.error;});
          record.liveTail=pending;void pending.catch(()=>{});await pending;
        } catch(error) { fail(error);throw record.error; }
      };
      // The framework classifies watcher calls as notifications by name. Use
      // the same session's request transport when draining the initial queue,
      // so even asynchronous custom-start handlers acknowledge actual completion.
      const lifecycle = new Set(['$onDidStartTask', '$onDidEndTask', '$onDidStartTaskProcess', '$onDidEndTaskProcess']);
      host.proxy = new Proxy(proxy, { get(target, key) {
        if (!lifecycle.has(key)) return Reflect.get(target, key, target);
        return (...values) => {
          if (!record.live) return Promise.resolve();
          if (record.hydrated) {
            const pending=record.liveTail.then(()=>deliver(key,values)).catch(error=>{fail(error);throw record.error;});
            record.liveTail=pending;void pending.catch(()=>{});return pending;
          }
          record.events.push({ key, values });
          return Promise.resolve();
        };
      } });
      const restore = async () => {
        const snapshot = await query.apply(host, args); current();
        if (!session || session.rpc.isDisposed) throw Error('Task restoration RPC session is unavailable.');
        if (!Array.isArray(snapshot)) throw Error('Task restoration did not return a running-task snapshot.');
        for (const value of snapshot) { confirmIdentity(value);record.known.add(value.id); }
        await proxy.$initLoadedTasks(snapshot); current();
        while (record.events.length) {
          const { key, values } = record.events.shift();
          await deliver(key, values);
        }
        record.hydrated = true;
      };
      record.ready = Promise.race([Promise.resolve().then(restore), retired]).catch(error => { fail(error); throw record.error; });
      // The upstream constructor ignores this promise's rejection. Preserve the
      // first failure in the command contract without an unhandled rejection or
      // a second (and possibly stale) upstream initialization snapshot.
      return record.ready.then(() => [], () => []);
    };
    prototype.dispose = function (...args) {
      const record = records.get(this);
      let failed = false, firstFailure;
      if (record) {
        records.delete(this); generation++;
        try { record.retire(); } catch (error) { failed = true; firstFailure = error; }
      }
      try {
        const result = dispose.apply(this, args);
        if (failed) throw firstFailure;
        return result;
      } catch (error) {
        if (failed && error !== firstFailure) throw new AggregateError([firstFailure, error], 'Task restoration and original session disposal failed.', { cause: firstFailure });
        throw error;
      }
    };
  }
  async function waitOriginal(expected) {
    const version = generation, current = [...records.values()];
    const changed = () => generation !== version || !current.length || expected !== undefined && expected !== version;
    if (changed()) throw Error('Task restoration session changed. Reload the window before retrying.');
    for (const record of current) if (record.failed) throw record.error;
    await Promise.all(current.map(record => record.ready));
    // A later snapshot can reveal a running original whose start event was
    // lost. Only add confirmed handles; absence never proves termination.
    await Promise.all(current.map(record => record.refresh()));
    // Also order watcher notifications sent after the initial restoration with
    // this command's response, including tasks ending just before a retry.
    for (;;) {
      const tails=current.map(record=>record.liveTail);
      await Promise.all(current.map((record,index)=>Promise.race([tails[index],record.retired])));
      await Promise.all(current.map(record => Promise.race([record.proxy.$initLoadedTasks([]), record.retired]).catch(error => {
        if (!record.failed) { record.failed = true; record.error = error; }
        throw record.error;
      })));
      if(current.every((record,index)=>record.liveTail===tails[index]))break;
    }
    if (changed() || current.some(record => !record.live)) throw Error('Task restoration session changed. Reload the window before retrying.');
    for (const record of current) if (record.failed) throw record.error;
    if (current.some(record => record.earlyProcessEnds.size || [...record.earlyTaskEvidence.values()].some(evidence => evidence?.identity || evidence?.ambiguous)))
      throw Error('Original task process identity is unresolved. Wait for its original task to end.');
    for (const record of current) record.initialBarrierComplete=true;
    return version;
  }
  function settleWaiter(waiter, failed, value) {
    if (waiter.done) return;
    waiter.done = true; clearTimeout(waiter.timer);
    waiter.entry?.waiters.delete(waiter); waiter.entry?.queued.delete(waiter);
    failed ? waiter.reject(value) : waiter.resolve(value);
  }
  function startWait(version, waiters) {
    const entry = { version, waiters: new Set(waiters), queued: new Set() }; pendingWait = entry;
    for (const waiter of waiters) waiter.entry = entry;
    const finish = (failed, value) => {
      const current = pendingWait === entry;
      if (current) pendingWait = undefined;
      for (const waiter of [...entry.waiters]) settleWaiter(waiter, failed, value);
      const queued = [...entry.queued]; entry.queued.clear();
      if (!queued.length) return;
      if (failed) { for (const waiter of queued) settleWaiter(waiter, true, value); return; }
      if (!current || generation !== version || !records.size) {
        const error = Error('Task restoration session changed. Reload the window before retrying.');
        for (const waiter of queued) settleWaiter(waiter, true, error);
        return;
      }
      // A queued caller needs a snapshot started after its own request.
      startWait(version, queued);
    };
    void waitOriginal(version).then(value => finish(false, value), error => finish(true, error));
  }
  function wait(expected) {
    const version = generation;
    if (!records.size || expected !== undefined && expected !== version) return Promise.reject(Error('Task restoration session changed. Reload the window before retrying.'));
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: undefined, entry: undefined, done: false };
      waiter.timer = setTimeout(() => settleWaiter(waiter, true, Object.assign(Error('Original task restoration is unconfirmed. Wait for its original state before retrying.'), { code: 'TASK_RESTORATION_UNCONFIRMED' })), waitTimeoutMs);
      // Do not replay a timed-out operation, or accept its older snapshot for
      // a later caller. Queue a fresh check only after the original settles.
      if (pendingWait?.version === version) { waiter.entry = pendingWait; pendingWait.queued.add(waiter); }
      else startWait(version, [waiter]);
    });
  }
  return { installOn, wait, registerCommands(registry) { registry.registerCommand({ id: COMMAND }, { execute: expected => wait(expected) }); } };
}
const restoration = createTaskRestoration();
function install() { restoration.installOn(require('@theia/plugin-ext/lib/main/browser/tasks-main').TasksMainImpl.prototype, require('@theia/plugin-ext/lib/common/rpc-protocol').RPCProtocolImpl.prototype); }
module.exports = { COMMAND, createTaskRestoration, install, registerCommands: restoration.registerCommands };
