import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { chmod, mkdtemp, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import WebSocket from "ws";
import { createDebugService, isMacSdkPath } from "../src/service.mjs";

test("macOS SDK accepts the system toolchain locations without traversal", () => {
  assert.equal(isMacSdkPath("/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk"), true);
  assert.equal(isMacSdkPath("/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk"), true);
  assert.equal(isMacSdkPath("/Applications/Xcode.app/Contents/Developer/../../private/SDK.sdk"), false);
  assert.equal(isMacSdkPath("/Users/example/SDK.sdk"), false);
});

test("ambiguous debug startup remains blocked after a new service instance opens the journal", async t => {
  const root = await mkdtemp(join(tmpdir(), "debug-service-restart-"));
  let starts = 0;
  const options = { journalFilename: join(root, "recovery.sqlite"), ownerForRequest: request => request.headers["x-owner"], workspaceStore: { get: () => ({ files: { "main.py": "print(1)" } }) },
    containerDebugBroker: { openContainerDebugProcess: async () => { starts++; throw Error("synthetic outcome unknown"); } } };
  let debug = createDebugService(options);
  const server = createServer((req, res) => { if (!debug.handler(req, res)) res.writeHead(404).end(); }); server.on("upgrade", (req, socket, head) => debug.handleUpgrade(req, socket, head));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await debug.close().catch(() => {}); await new Promise(resolve => server.close(resolve)); });
  const address = `127.0.0.1:${server.address().port}`;
  const open = () => new WebSocket(`ws://${address}/runtime/debug?projectId=project&activePath=main.py&runtimeId=0123456789abcdef01234567`, "ynx-code-dap-v1", { headers: { origin: `http://${address}`, "x-owner": "owner" } });
  const first = open(), messages = [];
  first.on("error", () => {}); first.on("message", raw => messages.push(JSON.parse(raw)));
  await new Promise(resolve => first.once("close", resolve));
  assert.equal(starts, 1); assert.ok(messages.some(value => value.type === "error"));
  await debug.close(); debug = createDebugService(options);
  assert.equal(debug.status().recoveryRequired, 1);
  const own = await fetch(`http://${address}/runtime/debug/recovery?projectId=project`, { headers: { "x-owner": "owner" } });
  const recorded = await own.json(); assert.equal(recorded.state, "unconfirmed"); assert.match(recorded.sessionId, /^[0-9a-f-]{36}$/);
  assert.equal(own.headers.get("cache-control"), "no-store");
  const other = await fetch(`http://${address}/runtime/debug/recovery?projectId=project`, { headers: { "x-owner": "other" } });
  assert.deepEqual(await other.json(), { protocolVersion: "ynx-code-dap-v1", projectId: "project", state: "not_recorded", sessionId: null });
  assert.equal((await fetch(`http://${address}/runtime/debug/recovery?projectId=project`)).status, 401);
  assert.equal((await fetch(`http://${address}/runtime/debug/recovery?projectId=project`, { method: "POST", headers: { "x-owner": "owner" } })).status, 405);
  assert.equal((await fetch(`http://${address}/runtime/debug/recovery?projectId=invalid%2Fpath`, { headers: { "x-owner": "owner" } })).status, 400);
  const unresolved = await fetch(`http://${address}/runtime/debug/recovery/stop?projectId=project&sessionId=${recorded.sessionId}`, { method: "POST", headers: { "x-owner": "owner", origin: `http://${address}` } });
  assert.equal(unresolved.status, 409); assert.equal((await unresolved.json()).code, "debug_recovery_unknown");
  const second = open();
  const status = await new Promise((resolve, reject) => {
    second.once("unexpected-response", (_request, response) => { response.resume(); resolve(response.statusCode); });
    second.once("open", () => { second.terminate(); reject(Error("Ambiguous session was redispatched")); }); second.once("error", reject);
  });
  assert.equal(status, 403); assert.equal(starts, 1);
});

test("a launched macOS LLDB session retains its workspace without descendant proof", async t => {
  const root = await mkdtemp(join(tmpdir(), "ynx-lldb-unconfirmed-")), compiler = join(root, "compiler"), adapter = join(root, "adapter");
  await writeFile(compiler, "#!/bin/sh\nwhile [ $# -gt 0 ]; do if [ \"$1\" = '-o' ]; then shift; printf '#!/bin/sh\\n' > \"$1\"; exit 0; fi; shift; done\nexit 1\n");
  await writeFile(adapter, "#!/usr/bin/env node\nprocess.stdin.resume();setInterval(()=>{},1000);\n");
  await chmod(compiler, 0o755); await chmod(adapter, 0o755);
  const debug = createDebugService({ root: join(root, "sessions"), compilerPath: compiler, adapterPath: adapter,
    sandbox: { kind: "macos-sandbox-exec", ready: true }, ownerForRequest: () => "owner",
    workspaceStore: { get: () => ({ files: { "main.cpp": "int main(){return 0;}\n" } }) },
    createLaunch: ({ workspace, command, args }) => ({ command, args, cwd: workspace, env: process.env }) });
  const server = createServer(); server.on("upgrade", debug.handleUpgrade); await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = `127.0.0.1:${server.address().port}`, messages = [];
  const socket = new WebSocket(`ws://${address}/runtime/debug?projectId=project&activePath=main.cpp`, "ynx-code-dap-v1", { headers: { origin: `http://${address}` } });
  socket.on("error", () => {}); socket.on("message", raw => messages.push(JSON.parse(raw)));
  t.after(async () => { socket.terminate(); await debug.close().catch(() => {}); await new Promise(resolve => server.close(resolve)); });
  for (let i = 0; i < 300 && !messages.some(value => value.type === "ready"); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(messages.some(value => value.type === "ready"));
  socket.send(JSON.stringify({ type: "dap", message: { seq: 1, type: "request", command: "launch", arguments: {} } }));
  socket.send(JSON.stringify({ type: "stop" }));
  for (let i = 0; i < 300 && !messages.some(value => value.code === "debug_recovery_required"); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(messages.some(value => value.code === "debug_recovery_required"));
  assert.equal(messages.some(value => value.type === "exit"), false);
  assert.equal(debug.status().recoveryRequired, 1);
  assert.equal((await readdir(join(root, "sessions"))).length, 1);
});

test("a pending adapter startup occupies the debug session quota", async t => {
  let release, entered, starts = 0, stops = 0, dispatchedSession;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const debug = createDebugService({ maxSessions: 1, ownerForRequest: request => request.headers["x-owner"], workspaceStore: { get: () => ({ files: { "main.py": "print(1)" } }) },
    containerDebugBroker: { openContainerDebugProcess: async value => {
      starts++; dispatchedSession = value.sessionId; entered(); await gate;
      return { child: spawn(process.execPath, ["-e", "process.stdin.resume();setInterval(()=>{},1000)"], { stdio: ["pipe", "pipe", "pipe"] }),
        program: "/synthetic/main.py", visibleRoot: "/synthetic", sandbox: { kind: "synthetic-broker" }, adapterId: "synthetic", cleanup: async () => { stops++; } };
    } } });
  const server = createServer((req, res) => { if (!debug.handler(req, res)) res.writeHead(404).end(); }); server.on("upgrade", debug.handleUpgrade); await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = `127.0.0.1:${server.address().port}`;
  const open = project => new WebSocket(`ws://${address}/runtime/debug?projectId=${project}&activePath=main.py&runtimeId=0123456789abcdef01234567`, "ynx-code-dap-v1", { headers: { origin: `http://${address}`, "x-owner": "owner" } });
  const first = open("first"), messages = []; first.on("error", () => {}); first.on("message", raw => messages.push(JSON.parse(raw)));
  t.after(async () => { release(); first.terminate(); await debug.close().catch(() => {}); await new Promise(resolve => server.close(resolve)); });
  await started;
  const second = open("second");
  const result = await new Promise((resolve, reject) => {
    second.once("unexpected-response", (_request, response) => { response.resume(); resolve(response.statusCode); });
    second.once("open", () => { second.terminate(); resolve("opened"); });
    second.once("error", reject);
  });
  assert.equal(result, 403);
  assert.equal(starts, 1);
  release();
  for (let i = 0; i < 300 && !messages.some(value => value.type === "ready"); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(messages.some(value => value.type === "ready"));
  const sessionId = messages.find(value => value.type === "ready").sessionId;
  assert.equal(dispatchedSession, sessionId);
  const stopUrl = `http://${address}/runtime/debug/recovery/stop?projectId=first&sessionId=${sessionId}`;
  const stop = (owner, origin = `http://${address}`) => fetch(stopUrl, { method: "POST", headers: { "x-owner": owner, origin } });
  assert.equal((await stop("other")).status, 409);
  assert.equal((await stop("owner", "http://example.invalid")).status, 403);
  const [left, right] = await Promise.all([stop("owner"), stop("owner")]);
  assert.equal(left.status, 200); assert.equal(right.status, 200);
  assert.equal((await left.json()).sessionId, sessionId);
  assert.equal(stops, 1);
  for (let i = 0; i < 300 && !messages.some(value => value.type === "exit"); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(messages.some(value => value.type === "exit"));
  assert.equal((await stop("owner")).status, 200); assert.equal(stops, 1);
  const receipt = await fetch(`http://${address}/runtime/debug/recovery?projectId=first&sessionId=${sessionId}`, { headers: { "x-owner": "owner" } }).then(value => value.json());
  assert.equal(receipt.receipt, "cleanup_recorded"); assert.equal(receipt.requestedSessionId, sessionId);
  const other = await fetch(`http://${address}/runtime/debug/recovery?projectId=first&sessionId=${sessionId}`, { headers: { "x-owner": "other" } }).then(value => value.json());
  assert.equal(other.receipt, "unknown");
});

test("disconnect during startup retains quota until the original child is cleaned", async t => {
  let release, entered, cleaned = 0;
  const gate = new Promise(resolve => { release = resolve; }), started = new Promise(resolve => { entered = resolve; });
  const debug = createDebugService({ maxSessions: 1, ownerForRequest: () => "owner", workspaceStore: { get: () => ({ files: { "main.py": "print(1)" } }) },
    containerDebugBroker: { openContainerDebugProcess: async () => {
      entered(); await gate;
      return { child: spawn(process.execPath, ["-e", "process.stdin.resume();setInterval(()=>{},1000)"], { stdio: ["pipe", "pipe", "pipe"] }),
        program: "/synthetic/main.py", visibleRoot: "/synthetic", sandbox: { kind: "synthetic-broker" }, adapterId: "synthetic", cleanup: async () => { cleaned++; } };
    } } });
  const server = createServer(); server.on("upgrade", debug.handleUpgrade); await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = `127.0.0.1:${server.address().port}`;
  const open = project => new WebSocket(`ws://${address}/runtime/debug?projectId=${project}&activePath=main.py&runtimeId=0123456789abcdef01234567`, "ynx-code-dap-v1", { headers: { origin: `http://${address}` } });
  const first = open("first"); first.on("error", () => {});
  t.after(async () => { release(); first.terminate(); await debug.close().catch(() => {}); await new Promise(resolve => server.close(resolve)); });
  await started;
  const closed = new Promise(resolve => first.once("close", resolve)); first.terminate(); await closed;
  const second = open("second");
  const result = await new Promise((resolve, reject) => {
    second.once("unexpected-response", (_request, response) => { response.resume(); resolve(response.statusCode); });
    second.once("open", () => { second.terminate(); resolve("opened"); }); second.once("error", reject);
  });
  assert.equal(result, 403);
  release();
  for (let i = 0; i < 300 && cleaned === 0; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(cleaned, 1);
});

test("unverified remote debug cleanup reports recovery instead of a successful exit", async t => {
  let child, starts = 0;
  const debug = createDebugService({ ownerForRequest: () => "synthetic-owner", workspaceStore: { get: () => ({ files: { "main.py": "print(1)" } }) },
    containerDebugBroker: { openContainerDebugProcess: async ({ projectId }) => (starts++, {
      child: child = spawn(process.execPath, ["-e", "process.stdin.resume();setInterval(()=>{},1000)"], { stdio: ["pipe", "pipe", "pipe"] }),
      program: "/synthetic/main.py", visibleRoot: "/synthetic", sandbox: { kind: "synthetic-broker" }, adapterId: "synthetic",
      cleanup: async () => { if (projectId === "project") throw Object.assign(new Error("synthetic secret must not appear in public errors"), { code: "remote_terminal_recovery_required" }); },
    }) } });
  const server = createServer(); server.on("upgrade", debug.handleUpgrade); await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = `127.0.0.1:${server.address().port}`, messages = [];
  const socket = new WebSocket(`ws://${address}/runtime/debug?projectId=project&activePath=main.py&runtimeId=0123456789abcdef01234567`, "ynx-code-dap-v1", { headers: { origin: `http://${address}` } });
  socket.on("error", () => {}); socket.on("message", raw => messages.push(JSON.parse(raw)));
  t.after(async () => { socket.terminate(); await debug.close().catch(() => {}); if (child?.exitCode === null && child?.signalCode === null) child.kill("SIGKILL"); await new Promise(resolve => server.close(resolve)); });
  for (let i = 0; i < 300 && !messages.some(value => value.type === "ready"); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(messages.some(value => value.type === "ready"));
  socket.send(JSON.stringify({ type: "stop" }));
  for (let i = 0; i < 300 && !messages.some(value => value.code === "debug_recovery_required"); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(messages.some(value => value.code === "debug_recovery_required"));
  const retry = new WebSocket(`ws://${address}/runtime/debug?projectId=project&activePath=main.py&runtimeId=0123456789abcdef01234567`, "ynx-code-dap-v1", { headers: { origin: `http://${address}` } });
  const status = await new Promise((resolve, reject) => {
    retry.once("unexpected-response", (_request, response) => { response.resume(); resolve(response.statusCode); });
    retry.once("open", () => reject(new Error("A new session bypassed unconfirmed cleanup")));
    retry.once("error", reject);
  });
  assert.equal(status, 403);
  assert.equal(starts, 1);
  const otherMessages = [], other = new WebSocket(`ws://${address}/runtime/debug?projectId=other&activePath=main.py&runtimeId=0123456789abcdef01234567`, "ynx-code-dap-v1", { headers: { origin: `http://${address}` } });
  other.on("error", () => {}); other.on("message", raw => otherMessages.push(JSON.parse(raw)));
  for (let i = 0; i < 300 && !otherMessages.some(value => value.type === "ready"); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(otherMessages.some(value => value.type === "ready"));
  other.send(JSON.stringify({ type: "stop" }));
  for (let i = 0; i < 300 && !otherMessages.some(value => value.type === "exit"); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(otherMessages.some(value => value.type === "exit"));
  assert.equal(starts, 2);
  await assert.rejects(debug.close(), { code: "interactive_cleanup_failed" });
  assert.ok(child.exitCode !== null || child.signalCode !== null);
  assert.equal(messages.some(value => value.type === "exit"), false);
  assert.equal(messages.some(value => value.code === "debug_recovery_required"), true);
  assert.equal(JSON.stringify(messages).includes("synthetic secret"), false); assert.equal(debug.status().cleanupFailures, 1);
});
