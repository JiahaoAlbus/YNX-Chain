import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { runStdioLanguageRequest } from "../src/cpp-lsp.mjs";
import { createActivityRegistry, createMaintenance } from "../../gateway/src/activity.mjs";

test("maintenance cancels queued language jobs and reaps running server processes", async () => {
  const children = [], controllers = Array.from({ length: 20 }, () => new AbortController());
  const config = { language: "cpp", label: "C++", extensions: new Set([".cpp"]), serverName: "synthetic-lsp", languageId: () => "cpp" };
  const jobs = controllers.map(controller => runStdioLanguageRequest({ files: { "main.cpp": "int main(){}" }, activePath: "main.cpp", operation: "documentSymbols" }, config, {
    signal: controller.signal,
    processFactory: async () => {
      const child = spawn(process.execPath, ["-e", "process.stdin.resume();setInterval(()=>{},1000)"], { stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
      children.push(child);
      return { child, visibleRoot: "/synthetic", executable: process.execPath, sandbox: { kind: "synthetic-process" } };
    },
  }));
  const outcomes = Promise.allSettled(jobs);
  for (let attempt = 0; children.length === 0 && attempt < 100; attempt++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(children.length > 0 && children.length < jobs.length, "some real processes run while other work queues");
  const started = children.length;
  for (const controller of controllers) controller.abort(Object.assign(new Error("maintenance"), { code: "service_maintenance" }));
  for (const result of await outcomes) { assert.equal(result.status, "rejected"); assert.equal(result.reason.code, "service_maintenance"); }
  assert.equal(children.length, started, "cancelled queued work never spawned");
  assert.ok(children.every(child => child.exitCode !== null || child.signalCode !== null), "all spawned children exited before request settlement");
});

function syntheticChild() {
  return Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(), exitCode: null, kill() {} });
}
const input = { files: { "main.cpp": "int main(){}" }, activePath: "main.cpp", operation: "documentSymbols" };
const config = { language: "cpp", label: "C++", extensions: new Set([".cpp"]), serverName: "synthetic-lsp", languageId: () => "cpp" };

test("a failed language server spawn rejects its request without crashing the host", async () => {
  let child;
  const job = runStdioLanguageRequest(input, config, { processFactory: async () => {
    child = spawn("/nonexistent-ynx-test/language-server", [], { stdio: ["pipe", "pipe", "pipe"] });
    return { child, visibleRoot: "/synthetic", executable: "/nonexistent-ynx-test/language-server", sandbox: { kind: "fixture" } };
  } });
  await assert.rejects(job, { code: "language_server_unavailable" });
  assert.equal(child.pid, undefined);
});
test("a broken language server input reports its original I/O error and reaps the child", async () => {
  const child = syntheticChild(), cause = Object.assign(Error("original pipe failure"), { code: "EPIPE" }); let killed = 0;
  child.kill = () => { killed++; queueMicrotask(() => { child.emit("exit", null); child.emit("close", null); }); };
  const job = runStdioLanguageRequest(input, config, { processFactory: async () => ({ child, visibleRoot: "/synthetic", sandbox: { kind: "fixture" } }) });
  await new Promise(resolve => setImmediate(resolve));child.stdin.emit("error", cause);
  await assert.rejects(job, error => error.code === "language_server_io_error" && error.cause === cause);
  assert.equal(killed, 1);
});
for (const stream of ["stdout", "stderr"]) test(`a broken language server ${stream} reports its original error`, async () => {
  const child = syntheticChild(), cause = Object.assign(Error(`original ${stream} failure`), { code: "EIO" }), controller = new AbortController(); let killed = 0;
  child.kill = () => { if (killed++) return; queueMicrotask(() => { child.emit("exit", null); child.emit("close", null); }); };
  const job = runStdioLanguageRequest(input, config, { signal: controller.signal, processFactory: async () => ({ child, visibleRoot: "/synthetic", sandbox: { kind: "fixture" } }) });
  void job.catch(() => {});
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.doesNotThrow(() => child[stream].emit("error", cause));
    await assert.rejects(job, error => error.code === "language_server_io_error" && error.cause === cause);
    assert.equal(killed, 1);
  } finally { controller.abort(Error("test cleanup")); }
});
for (const [name, frame] of [["declared body", "Content-Length: 67108865\r\n\r\n"], ["header", "x".repeat(8193)]]) test(`an oversized language protocol ${name} fails instead of waiting for unbounded output`, async () => {
  const child = syntheticChild(), controller = new AbortController();let killed = 0;
  child.kill = () => { if (killed++) return; child.exitCode = 1;queueMicrotask(() => { child.emit("exit", 1); child.emit("close", 1); }); };
  const job = runStdioLanguageRequest(input, config, { signal: controller.signal, processFactory: async () => ({ child, visibleRoot: "/synthetic", sandbox: { kind: "fixture" } }) });
  const timer = setTimeout(() => controller.abort(Error("protocol frame did not settle")), 250);
  try {
    await new Promise(resolve => setImmediate(resolve));child.stdout.write(frame);
    await assert.rejects(job, { code: "language_protocol_too_large" });assert.equal(killed, 1);
  } finally { clearTimeout(timer);controller.abort(Error("test cleanup")); }
});
for (const [name, frame] of [["missing length", "Content-Type: application/vscode-jsonrpc\r\n\r\n"], ["prefixed length", "X-Content-Length: 2\r\n\r\n{}"], ["duplicate length", "Content-Length: 2\r\nContent-Length: 2\r\n\r\n{}"], ["malformed duplicate", "Content-Length: 2\r\nContent-Length: invalid\r\n\r\n{}"]]) test(`a malformed language protocol ${name} fails promptly`, async () => {
  const child = syntheticChild(), controller = new AbortController();let killed = 0;
  child.kill = () => { if (killed++) return;child.exitCode = 1;queueMicrotask(() => { child.emit("exit", 1);child.emit("close", 1); }); };
  const job = runStdioLanguageRequest(input, config, { signal: controller.signal, processFactory: async () => ({ child, visibleRoot: "/synthetic", sandbox: { kind: "fixture" } }) });
  const timer = setTimeout(() => controller.abort(Error("malformed frame did not settle")), 250);
  try { await new Promise(resolve => setImmediate(resolve));child.stdout.write(frame);await assert.rejects(job, { code: "language_protocol_invalid" });assert.equal(killed, 1); }
  finally { clearTimeout(timer);controller.abort(Error("test cleanup")); }
});

for (const scenario of ["absent", "empty", "exited", "tail", "malformed", "stale"]) test(`diagnostic notification ${scenario}`, async () => {
  const script = `let b=Buffer.alloc(0);const send=(m,done)=>{const r=JSON.stringify(m);process.stdout.write('Content-Length: '+Buffer.byteLength(r)+'\\r\\n\\r\\n'+r,done)};process.stdin.on('data',c=>{b=Buffer.concat([b,c]);for(;;){const i=b.indexOf('\\r\\n\\r\\n');if(i<0)return;const n=Number(/Content-Length:\\s*(\\d+)/i.exec(b.subarray(0,i).toString())[1]);if(b.length<i+4+n)return;const m=JSON.parse(b.subarray(i+4,i+4+n));b=b.subarray(i+4+n);if(m.id!==undefined)send({jsonrpc:'2.0',id:m.id,result:m.method==='initialize'?{capabilities:{}}:null});if(${scenario === "stale"}&&m.method==='textDocument/didOpen'){send({jsonrpc:'2.0',method:'textDocument/publishDiagnostics',params:{uri:m.params.textDocument.uri,version:0,diagnostics:[{message:'stale'}]}});send({jsonrpc:'2.0',method:'textDocument/publishDiagnostics',params:{uri:m.params.textDocument.uri,version:1,diagnostics:[]}});}if(${scenario === "empty" || scenario === "tail" || scenario === "malformed"}&&m.method==='textDocument/didOpen')send({jsonrpc:'2.0',method:'textDocument/publishDiagnostics',params:{uri:m.params.textDocument.uri,...(${scenario === "malformed"}?{}:{diagnostics:[]})}},${scenario === "tail"}?()=>process.exit(0):undefined);if(${scenario === "exited"}&&m.method==='textDocument/didOpen')process.exit(7);if(m.method==='exit')process.exit(0);}});`;
  let child;
  const job = runStdioLanguageRequest({ ...input, operation: "diagnostics" }, config, { processFactory: async () => {
    child = spawn(process.execPath, ["-e", script], { stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
    return { child, visibleRoot: "/synthetic", executable: process.execPath, sandbox: { kind: "fixture" } };
  } });
  if (scenario === "empty" || scenario === "tail" || scenario === "stale") assert.deepEqual((await job).result, []);
  else await assert.rejects(job, { code: scenario === "exited" ? "language_server_exited" : scenario === "malformed" ? "language_invalid_diagnostics" : "language_notification_timeout" });
  assert.ok(child.exitCode !== null || child.signalCode !== null);
});

test("an unreaped language child preserves its failure and never releases the remote workspace", async () => {
  const child = syntheticChild(), controller = new AbortController(), activity = createActivityRegistry();
  let cleanupCalled = false, storesClosed = false;
  const job = activity.operation("language", () => runStdioLanguageRequest(input, config, { signal: controller.signal,
    processFactory: async () => ({ child, visibleRoot: "/synthetic", sandbox: { kind: "fixture" }, cleanup() { cleanupCalled = true; throw Object.assign(new Error("cleanup failed"), { code: "EIO" }); } }),
  }));
  await new Promise(resolve => setImmediate(resolve)); controller.abort(Object.assign(new Error("maintenance"), { code: "service_maintenance" }));
  await assert.rejects(job, { code: "child_exit_timeout" });
  assert.equal(cleanupCalled, false); assert.equal(activity.snapshot().unsafeCleanupCount, 1);
  const result = await createMaintenance({ activity, drainTimeoutMs: 10, cancelTimeoutMs: 10, stopInteractive: async () => {}, cancelWork() {}, checkpoint() {}, closeStores() { storesClosed = true; } })();
  assert.equal(result.cleanShutdown, false); assert.equal(storesClosed, false);
});

test("a tail protocol frame after abort cannot throw from a pipe callback", async () => {
  const child = syntheticChild(), controller = new AbortController(); let closed = false;
  child.kill = () => {
    if (closed) return; closed = true;
    queueMicrotask(() => {
      const body = JSON.stringify({ jsonrpc: "2.0", id: 99, method: "workspace/configuration", params: { items: [] } });
      child.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
      child.emit("exit", null); child.emit("close", null);
    });
  };
  const job = runStdioLanguageRequest(input, config, { signal: controller.signal,
    processFactory: async () => ({ child, visibleRoot: "/synthetic", sandbox: { kind: "fixture" } }),
  });
  await new Promise(resolve => setImmediate(resolve)); controller.abort(Object.assign(new Error("maintenance"), { code: "service_maintenance" }));
  await assert.rejects(job, { code: "service_maintenance" });
  await new Promise(resolve => setImmediate(resolve)); assert.equal(closed, true);
});
