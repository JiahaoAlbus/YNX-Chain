'use strict';
const { realpath } = require('node:fs/promises');
const { isAbsolute, relative, sep } = require('node:path');
const pendingBarriers = new WeakMap(), pendingScopeResolutions = new WeakMap();
const containsPath = (parent,child) => { const part=relative(parent,child);return part==='' || part!=='..' && !part.startsWith('..'+sep) && !isAbsolute(part); };
// The original Theia task handles and their request markers are the only
// authority for restored tasks. Never stop a task merely because it looks like
// a build, and never turn an empty, uninitialized snapshot into readiness.
function createCppRestorationGuard(vscode, root, ownRequests, options = {}) {
  let generation, checkedSnapshot;
  const canonical = options.realpath || realpath;
  const messages = {
    unavailable: 'C/C++ task restoration is unavailable. Check the original task terminal before retrying.',
    ambiguous: 'C/C++ task ownership is ambiguous. Check the original task terminal before retrying.',
    previous: 'A previous C/C++ task is still running or its project is unknown. Check its original task terminal before retrying.',
    changed: 'C/C++ task state changed. Check the original task terminal before retrying.',
    ...options.messages,
  };
  const unavailable = () => Error(messages.unavailable);
  function observe(execution) {
    const task=execution?.task, definition=task?.definition, scope=task?.scope, uri=scope?.uri;
    if (!execution || typeof execution !== 'object' || !task || typeof task !== 'object' || !definition || typeof definition !== 'object' || Array.isArray(definition)) throw unavailable();
    const marked=!!definition && Object.hasOwn(definition,'__ynxExecutionRequest'), request=definition?.__ynxExecutionRequest;
    // TaskExecution and Task objects can remain the same while their exposed
    // ownership or project fields change during an asynchronous barrier.
    return [execution,task,definition,marked,request,typeof request==='string' && ownRequests.has(request),task?.source,task?.name,scope,uri,uri?.scheme,uri?.fsPath];
  }
  const same = (snapshot, executions) => Array.isArray(executions) && snapshot.length===executions.length && snapshot.every((item,index) => {
    const current=observe(executions[index]); return item.every((value,field)=>Object.is(value,current[field]));
  });
  async function resolveScope(path) {
    const commands=vscode.commands;let pending=pendingScopeResolutions.get(commands);
    if(!pending){pending=new Set();pendingScopeResolutions.set(commands,pending);}
    // A foreign project's filesystem may stall. Read-only lookups can be
    // retired, but a late result must never authorize this or a later run.
    if(pending.size>=2)throw unavailable();
    const original=Promise.resolve().then(()=>canonical(path));pending.add(original);
    void original.then(()=>pending.delete(original),()=>pending.delete(original));
    let timer;try{return await Promise.race([original,new Promise((_,reject)=>{timer=setTimeout(()=>reject(unavailable()),options.scopeTimeoutMs??5000);})]);}
    finally{clearTimeout(timer);}
  }
  async function barrier() {
    if (typeof vscode.commands?.executeCommand !== 'function') throw unavailable();
    const commands=vscode.commands;let pending=pendingBarriers.get(commands);
    if(!pending){pending=new Set();pendingBarriers.set(commands,pending);}
    // The command is read-only; ignore late replies and cap outstanding calls
    // across guards so repeated user retries cannot accumulate indefinitely.
    if(pending.size>=2)throw unavailable();
    const expected=generation,original=Promise.resolve().then(()=>commands.executeCommand('ynx.workbench.awaitTaskRestoration',expected));pending.add(original);
    void original.then(()=>pending.delete(original),()=>pending.delete(original));
    let timer,value;
    try{value=await Promise.race([original,new Promise((_,reject)=>{timer=setTimeout(()=>reject(unavailable()),options.barrierTimeoutMs??5000);})]);}
    finally{clearTimeout(timer);}
    if (!Number.isSafeInteger(value) || value <= 0 || generation !== undefined && generation !== value) throw unavailable();
    generation = value;
  }
  async function verify() {
    checkedSnapshot = undefined;
    // A busy workspace can keep changing between the two observations.
    // Retry brief churn, but do not leave the user's operation pending forever.
    for (let attempt = 0; attempt < 3; attempt++) {
      await barrier();
      const tasks = vscode.tasks?.taskExecutions;
      if (!Array.isArray(tasks)) throw unavailable();
      const observed = tasks.map(observe);
      const seenOwned = new Set(), scopeProofs = [];
      for (const item of observed) {
        const [, , , marked, request, owned, source, name, , , scheme, path] = item;
        const legacyOwned = source === 'YNX C/C++' || /^YNX: (?:Build|Run) active C(?:\+\+)?$/.test(name || '');
        if (!marked && !legacyOwned) continue;
        if (owned) {
          if (seenOwned.has(request)) throw Error(messages.ambiguous);
          seenOwned.add(request); continue;
        }
        if (scheme === 'file' && typeof path === 'string' && isAbsolute(path)) {
          let actual; try { actual = await resolveScope(path); } catch { throw unavailable(); }
          if (!containsPath(root,actual) && !containsPath(actual,root)) { scopeProofs.push([path,actual]);continue; }
        }
        throw Error(messages.previous);
      }
      await barrier();
      for (const [path,original] of scopeProofs) {
        let actual;try { actual=await resolveScope(path); } catch { throw unavailable(); }
        if (actual!==original) throw Error(messages.changed);
      }
      const current = vscode.tasks?.taskExecutions;
      if (!Array.isArray(current)) throw unavailable();
      if (same(observed,current)) { checkedSnapshot = observed; return; }
    }
    throw Error(messages.changed);
  }
  function assertCurrent() {
    const current = vscode.tasks?.taskExecutions;
    if (!checkedSnapshot || !same(checkedSnapshot,current)) throw Error(messages.changed);
  }
  return { verify, assertCurrent };
}
module.exports = { createCppRestorationGuard };
