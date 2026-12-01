import { createSessionLifecycle, closeWebSockets, waitForExit } from "../../workspace-agent/src/session-lifecycle.mjs";
import { randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { WebSocketServer } from "ws";
import {
  detectSandbox,
  resolveExecutable,
  sandboxLaunch,
} from "../../workspace-agent/src/sandbox.mjs";
import {
  materializeSnapshot,
  safeWorkspaceJoin,
} from "../../workspace-agent/src/workspace-files.mjs";
import { isWorkspacePath } from "../../workspace-agent/src/workspace-path.mjs";
import { createDebugRecoveryJournal } from "./recovery-journal.mjs";
import { prepareRestrictedAppleBuild } from "./apple-restricted-build.mjs";

const PROTOCOL = "ynx-code-dap-v1",
  MAX_MESSAGE = 1024 * 1024,
  MAX_PENDING_INPUT_BYTES = 4 * 1024 * 1024,
  MAX_PENDING_INPUT_WRITES = 64,
  DEFAULT_DEBUGPY_ROOT = fileURLToPath(
    new URL("../../../.ynx-debugpy", import.meta.url),
  ),
  execFileAsync = promisify(execFile),
  ALLOWED = new Set([
    "initialize",
    "launch",
    "setBreakpoints",
    "setExceptionBreakpoints",
    "configurationDone",
    "threads",
    "stackTrace",
    "scopes",
    "variables",
    "continue",
    "next",
    "stepIn",
    "stepOut",
    "pause",
    "evaluate",
    "disconnect",
    "terminate",
  ]);

export function createDebugService(options) {
  const { workspaceStore, ownerForRequest } = options,
    sandbox = detectSandbox(options),
    createLaunch = options.createLaunch || sandboxLaunch,
    root = options.root || join(tmpdir(), "ynx-code-debug"),
    maxSessions = bounded(options.maxSessions, 8, 1, 64),
    maxOwnerSessions = bounded(options.maxOwnerSessions, 2, 1, 8),
    launchNoticeMs = bounded(options.launchNoticeMs, 15_000, 25, 60_000),
    wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE }),
    sessions = new Map(), admissions = new Map(), journal = createDebugRecoveryJournal(options.journalFilename || ":memory:");
  const lifecycle = createSessionLifecycle();
  function handler(request, response) {
    const url = new URL(request.url, `http://${request.headers.host || "127.0.0.1"}`);
    if (url.pathname !== "/runtime/debug/recovery" && url.pathname !== "/runtime/debug/recovery/stop") return false;
    const owner = ownerForRequest(request), projectId = url.searchParams.get("projectId");
    const reply = (status, value) => { response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }); response.end(JSON.stringify(value)); return true; };
    if (!owner) return reply(401, { code: "workspace_session_required" });
    const stopping = url.pathname.endsWith("/stop");
    if (request.method !== (stopping ? "POST" : "GET")) return reply(405, { code: "method_not_allowed" });
    if (!validId(projectId)) return reply(400, { code: "invalid_project_id" });
    const requestedSessionId = url.searchParams.get("sessionId");
    if (requestedSessionId !== null && !/^[0-9a-f-]{36}$/.test(requestedSessionId)) return reply(400, { code: "invalid_session_id" });
    if (stopping) {
      if (!sameOrigin(request)) return reply(403, { code: "invalid_origin" });
      if (!requestedSessionId) return reply(400, { code: "invalid_session_id" });
      if (!lifecycle.accepting()) return reply(503, { code: "service_maintenance" });
      if (journal.hasReceipt(owner, projectId, requestedSessionId)) return reply(200, { protocolVersion: PROTOCOL, projectId, sessionId: requestedSessionId, receipt: "cleanup_recorded" });
      const original = sessions.get(requestedSessionId);
      if (journal.pending(owner, projectId) !== requestedSessionId || !original || original.owner !== owner || original.projectId !== projectId)
        return reply(409, { code: "debug_recovery_unknown", message: "The original debug session cannot be safely located; its record remains protected." });
      void finish(original, { code: 0, reason: "recovery_stop" }).then(result => {
        if (!result.ok) return reply(409, { code: "debug_recovery_required", message: "Original debug cleanup remains unconfirmed." });
        return reply(200, { protocolVersion: PROTOCOL, projectId, sessionId: requestedSessionId, receipt: "cleanup_recorded" });
      }).catch(() => reply(503, { code: "debug_recovery_required", message: "Original debug cleanup remains unconfirmed." }));
      return true;
    }
    const sessionId = journal.pending(owner, projectId) || null;
    const result = { protocolVersion: PROTOCOL, projectId, state: sessionId ? "unconfirmed" : "not_recorded", sessionId };
    if (requestedSessionId !== null) { result.requestedSessionId = requestedSessionId; result.receipt = journal.hasReceipt(owner, projectId, requestedSessionId) ? "cleanup_recorded" : "unknown"; }
    return reply(200, result);
  }
  function handleUpgrade(request, socket, head) {
    const url = new URL(
      request.url,
      `http://${request.headers.host || "127.0.0.1"}`,
    );
    if (url.pathname !== "/runtime/debug") return false;
    const owner = ownerForRequest(request),
      projectId = url.searchParams.get("projectId"),
      activePath = url.searchParams.get("activePath"),
      runtimeId = url.searchParams.get("runtimeId"),
      language = debugLanguage(activePath);
    if (
      !lifecycle.accepting() ||
      !owner ||
      !validId(projectId) ||
      !safePath(activePath) ||
      !language ||
      (containerDebugLanguage(language) &&
        options.containerDebugBroker &&
        !validRuntimeId(runtimeId)) ||
      !sameOrigin(request) ||
      request.headers["sec-websocket-protocol"] !== PROTOCOL ||
      (!sandbox.ready &&
        !(containerDebugLanguage(language) && options.containerDebugBroker)) ||
      journal.pending(owner, projectId) ||
      [...sessions.values()].some(value => value.owner === owner && value.projectId === projectId && value.closed) ||
      sessions.size + admissions.size >= maxSessions ||
      [...sessions.values(), ...admissions.values()].filter((value) => value.owner === owner).length >=
        maxOwnerSessions
    ) {
      reject(socket);
      return true;
    }
    const reservation = Symbol("debug admission");
    admissions.set(reservation, { owner });
    const abandoned = () => admissions.delete(reservation);
    socket.once("close", abandoned);
    try {
      wss.handleUpgrade(request, socket, head, (websocket) => {
        socket.removeListener("close", abandoned);
        wss.emit("connection", websocket, request, { owner, projectId, activePath, runtimeId, reservation });
      });
    } catch (error) { abandoned(); throw error; }
    return true;
  }
  wss.on("connection", (websocket, _request, identity) =>
    lifecycle.start(() => start(websocket, identity)).catch((error) => {
      send(websocket, {
        type: "error",
        code: error.code || "debug_start_failed",
        message:
          error.publicMessage ||
          error.message ||
          "Debug session could not start.",
      });
      websocket.close(1011, "Debug start failed");
    }).finally(() => admissions.delete(identity.reservation)),
  );
  async function start(websocket, { owner, projectId, activePath, runtimeId }) {
    const snapshot = workspaceStore.get(owner, projectId);
    if (!snapshot || !Object.hasOwn(snapshot.files, activePath))
      throw fault(
        "Workspace or active source was not found.",
        "workspace_not_found",
      );
    const language = debugLanguage(activePath);
    let toolchain;
    if (!(containerDebugLanguage(language) && options.containerDebugBroker)) {
      if (language === "rust") throw fault("Rust debugging requires a selected reviewed LXD runtime.", "debug_runtime_required");
      toolchain = await resolveToolchain(language, options);
      if (!toolchain) throw fault(language === "python" ? "The reviewed Python debugpy adapter is unavailable." : "The reviewed C/C++ compiler or LLDB DAP adapter is unavailable.", "debug_adapter_unavailable");
    }
    const sessionId = randomUUID();
    if (containerDebugLanguage(language) && options.containerDebugBroker) {
      journal.begin(owner, projectId, sessionId);
      const handle =
        await options.containerDebugBroker.openContainerDebugProcess({
          owner,
          runtimeId,
          projectId,
          files: snapshot.files,
          activePath,
          language,
          sessionId,
        });
      attach(websocket, {
        sessionId,
        owner,
        projectId,
        activePath,
        language,
        workspace: null,
        program: handle.program,
        visibleRoot: handle.visibleRoot,
        child: handle.child,
        cleanup: handle.cleanup,
        adapterId: handle.adapterId,
        sandboxKind: handle.sandbox.kind,
      });
      return;
    }
    const workspace = await realpath(
        await mkdtemp(join(await ensureRoot(root), "debug-")),
      );
    try {
      await mkdir(join(workspace, ".tmp"), { mode: 0o700 });
      await mkdir(join(workspace, ".ynx-build"), { mode: 0o700 });
      await materializeSnapshot(workspace, snapshot);
    } catch (error) {
      await rm(workspace, { recursive: true, force: true });
      throw error;
    }
    const source = safeWorkspaceJoin(workspace, activePath),
      program =
        language === "python"
          ? source
          : join(workspace, ".ynx-build", "debug-program"),
      visibleRoot =
        sandbox.kind === "macos-sandbox-exec" ? workspace : "/workspace";
    if (language !== "python") {
      const platformArgs = await compilerPlatformArgs();
      const restrictedAppleBuild = process.platform === "darwin" && sandbox.kind === "macos-sandbox-exec" && !options.compilerPath && !options.createLaunch
        ? await prepareRestrictedAppleBuild({ sandbox, workspace, language, source, program, platformArgs, createLaunch, run }) : null;
      if (restrictedAppleBuild) {
        journal.begin(owner, projectId, sessionId);
        await restrictedAppleBuild();
      } else {
        const compileLaunch = createLaunch({
          sandbox,
          workspace,
          command: toolchain.compiler,
          args: [
            language === "c" ? "-std=c17" : "-std=c++20",
            ...platformArgs,
            "-g",
            "-O0",
            "-fno-omit-frame-pointer",
            source,
            "-o",
            program,
          ],
        });
        // Reserve immediately before the first user-code execution. A failure
        // while computing launch arguments has not dispatched the compiler.
        journal.begin(owner, projectId, sessionId);
        const compiled = await run(compileLaunch, 30_000);
        if (compiled.code !== 0) {
          // The compiler's own exit does not prove that its descendants have
          // stopped writing. Keep both workspace and original journal entry.
          throw Object.assign(
            fault("Debug build failed.", "debug_build_failed"),
            {
              publicMessage: `Debug build failed. The workspace is retained for recovery:\n${compiled.output.slice(0, 32_000)}`,
            },
          );
        }
      }
    }
    const adapterLaunch = createLaunch({
        sandbox,
        workspace,
        command: toolchain.adapter,
        args: toolchain.adapterArgs,
        writeWorkspace: true,
        readOnlyBinds: toolchain.readOnlyBinds,
      });
    // C/C++ already reserved before compilation; Python's adapter is its
    // first external execution that can involve the user's project.
    if (language === "python") journal.begin(owner, projectId, sessionId);
    const child = spawn(adapterLaunch.command, adapterLaunch.args, {
        cwd: adapterLaunch.cwd,
        env: adapterLaunch.env,
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
    attach(websocket, {
      sessionId,
      owner,
      projectId,
      activePath,
      language,
      workspace,
      program:
        language === "python"
          ? `${visibleRoot}/${activePath}`
          : `${visibleRoot}/.ynx-build/debug-program`,
      visibleRoot,
      child,
      cleanup: null,
      adapterId: toolchain.adapterId,
      sandboxKind: sandbox.kind,
    });
  }
  function attach(websocket, value) {
    const state = {
      sessionId: value.sessionId || randomUUID(),
      ...value,
      websocket,
      buffer: Buffer.alloc(0),
      closed: false,
      pendingWrites: new Set(),
      pendingBytes: 0,
      lastActivity: Date.now(),
    };
    sessions.set(state.sessionId, state);
    state.child.stdin.on("error", () => inputFailure(state));
    send(websocket, {
      type: "ready",
      protocolVersion: PROTOCOL,
      sessionId: state.sessionId,
      adapter: state.adapterId,
      language: state.language,
      sandbox: { kind: state.sandboxKind, network: false },
      program: state.program,
    });
    state.child.stdout.on("data", (chunk) => parse(state, chunk));
    state.child.stderr.setEncoding("utf8");
    state.child.stderr.on("data", (chunk) =>
      send(websocket, {
        type: "adapter-stderr",
        data: chunk.slice(0, 32_000),
      }),
    );
    state.child.on("exit", () => { state.processExited = true; });
    state.exited = new Promise(resolve => state.child.on("close", code => {
      state.processExited = true;
      resolve(); finish(state, { code: code ?? 0, reason: "adapter_exit" });
    }));
    state.child.on("error", () =>
      finish(state, { code: 1, reason: "adapter_error" }),
    );
    websocket.on("message", (raw) => receive(state, raw));
    websocket.on("close", () =>
      finish(state, { code: 130, reason: "client_close" }),
    );
    websocket.on("error", () =>
      finish(state, { code: 130, reason: "client_error" }),
    );
    if (websocket.readyState !== 1) void finish(state, { code: 130, reason: "client_close_during_start" });
    state.timer = setInterval(() => {
      if (Date.now() - state.lastActivity > 30 * 60_000)
        finish(state, { code: 124, reason: "idle_timeout" });
    }, 30_000);
  }
  function receive(state, raw) {
    if (!lifecycle.accepting() || state.closed) return;
    state.lastActivity = Date.now();
    let envelope;
    try {
      envelope = JSON.parse(String(raw));
    } catch {
      return send(state.websocket, {
        type: "error",
        code: "invalid_dap_message",
        message: "DAP envelope must be JSON.",
      });
    }
    if (envelope?.type === "stop" && Object.keys(envelope).length === 1) {
      void finish(state, { code: 0, reason: "client_stop" });
      return;
    }
    const message = envelope?.type === "dap" ? envelope.message : null;
    if (
      !message ||
      message.type !== "request" ||
      !Number.isInteger(message.seq) ||
      !ALLOWED.has(message.command)
    )
      return send(state.websocket, {
        type: "error",
        code: "unapproved_dap_request",
        message: "DAP request is not approved.",
      });
    const next = structuredClone(message);
    if (next.command === "launch") {
      // The adapter may create independently sessioned descendants before it
      // returns a DAP response. A missing response is not evidence of no launch.
      const shared = {
        program: state.program,
        cwd: state.visibleRoot,
        args: validArgs(next.arguments?.args),
        stopOnEntry: Boolean(next.arguments?.stopOnEntry),
      };
      next.arguments =
        state.language === "python"
          ? {
              ...shared,
              justMyCode: true,
              subProcess: false,
              console: "internalConsole",
            }
          : state.language === "go"
            ? {
                ...shared,
                mode: "debug",
                showGlobalVariables: false,
                showRegisters: false,
                hideSystemGoroutines: true,
              }
            : state.language === "node"
              ? {
                  ...shared,
                  type: "pwa-node",
                  request: "launch",
                  name: "YNX Node Debug",
                  runtimeExecutable:
                    options.containerNodePath || "/opt/node-v22.23.1/bin/node",
                  runtimeArgs: [],
                  console: "internalConsole",
                  outputCapture: "std",
                  autoAttachChildProcesses: false,
                  sourceMaps: true,
                  // The standalone server creates a child DAP session. Pause
                  // that target until the reviewed bridge reapplies the
                  // already-approved source breakpoints to the child session.
                  stopOnEntry: true,
                }
              : shared;
    }
    if (next.command === "setBreakpoints") {
      const path = next.arguments?.source?.path;
      if (!safePath(path))
        return send(state.websocket, { type: "dap", message: { seq: next.seq, type: "response", request_seq: next.seq, command: next.command, success: false, message: "Breakpoint source must be workspace-relative." } });
      const breakpoints = next.arguments?.breakpoints ?? [];
      if (!Array.isArray(breakpoints) || breakpoints.length > 256 || breakpoints.some(value => !Number.isSafeInteger(value?.line) || value.line <= 0 || value.line > 2_147_483_647)) {
        return send(state.websocket, { type: "dap", message: { seq: next.seq, type: "response", request_seq: next.seq, command: next.command, success: false, message: "Breakpoints must contain at most 256 valid positive line numbers." } });
      }
      next.arguments.source.path = `${state.visibleRoot}/${path}`;
      next.arguments.breakpoints = breakpoints;
    }
    if (!writeDap(state, next, () => inputFailure(state), () => { if (next.command === "launch") state.targetMayHaveStarted = true; }))
      return send(state.websocket, { type: "dap", message: { seq: next.seq, type: "response", request_seq: next.seq, command: next.command, success: false, message: "Debug adapter is busy; this request was not sent." } });
    if (next.command === "launch" && !state.launchNotice && !state.closed) {
      state.launchRequestSeq = next.seq;
      state.launchNotice = setTimeout(() => {
        if (!state.closed) send(state.websocket, { type: "launch-pending", sessionId: state.sessionId, message: "Debug launch has not been confirmed. The original session remains unconfirmed; wait or stop it before retrying." });
      }, launchNoticeMs);
    }
  }
  function inputFailure(state) {
    if (state.inputUnconfirmed) return;
    state.inputUnconfirmed = true;
    if (state.closed) return;
    send(state.websocket, { type: "error", code: "debug_input_unconfirmed", message: "Debug request delivery is unconfirmed. The original session remains protected; do not repeat the request." });
    void finish(state, { code: 1, reason: "adapter_input_unconfirmed" });
  }
  function parse(state, chunk) {
    state.buffer = Buffer.concat([state.buffer, chunk]);
    while (state.buffer.length) {
      const split = state.buffer.indexOf("\r\n\r\n");
      if (split < 0) {
        if (state.buffer.length > MAX_MESSAGE)
          finish(state, { code: 1, reason: "adapter_message_too_large" });
        return;
      }
      const header = state.buffer.subarray(0, split).toString("ascii"),
        length = Number(header.match(/Content-Length:\s*(\d+)/i)?.[1]);
      if (!Number.isInteger(length) || length < 0 || length > MAX_MESSAGE) {
        finish(state, { code: 1, reason: "invalid_adapter_frame" });
        return;
      }
      const end = split + 4 + length;
      if (state.buffer.length < end) return;
      const body = state.buffer.subarray(split + 4, end).toString("utf8");
      state.buffer = state.buffer.subarray(end);
      try {
        const message = JSON.parse(body);
        if ((message.type === "event" && message.event === "initialized") || (message.type === "response" && message.command === "launch" && message.request_seq === state.launchRequestSeq)) {
          clearTimeout(state.launchNotice); state.launchNotice = undefined;
        }
        if (message.type === "response" && message.command === "stackTrace" && Array.isArray(message.body?.stackFrames)) {
          const prefix = `${state.visibleRoot}/`;
          for (const frame of message.body.stackFrames) {
            const source = frame?.source;
            if (!source || typeof source !== "object") continue;
            delete source.workspacePath;
            if (typeof source.path === "string" && source.path.startsWith(prefix)) {
              const relative = source.path.slice(prefix.length);
              if (safePath(relative)) source.workspacePath = relative;
            }
          }
        }
        send(state.websocket, { type: "dap", message });
      } catch {
        finish(state, { code: 1, reason: "invalid_adapter_json" });
        return;
      }
    }
  }
  function finish(state, result) {
    return lifecycle.finish(state, () => performFinish(state, result));
  }
  async function performFinish(state, result) {
    clearInterval(state.timer);
    clearTimeout(state.launchNotice);
    try {
      if (state.processExited) await waitForExitedStreams(state.exited);
      else await waitForExit(state.exited, signal => {
        // The process may exit while its inherited streams are still open.
        // A reaped PID no longer identifies the original adapter.
        if (state.processExited) return;
        try {
          if (state.child.pid && process.platform !== "win32") process.kill(-state.child.pid, signal);
        } catch {}
        // Container/SSH brokers may return a child that is not a process-group
        // leader. Reap that client as well before releasing its runtime lease.
        try { state.child.kill(signal); } catch {}
      });
      await waitForPendingDebugWrites(state);
      if (state.inputUnconfirmed) throw fault("Debug request delivery is unconfirmed.", "debug_input_unconfirmed");
      if (state.workspace && state.sandboxKind === "macos-sandbox-exec" && state.adapterId === "lldb-dap" && state.targetMayHaveStarted) {
        throw fault("The original LLDB descendant lifecycle is unconfirmed.", "debug_descendant_unconfirmed");
      }
      await state.cleanup?.();
      if (state.workspace) await rm(state.workspace, { recursive: true, force: true });
      journal.complete(state.owner, state.projectId, state.sessionId);
    }
    catch (error) {
      send(state.websocket, { type: "error", code: "debug_recovery_required", message: "Debug cleanup could not be verified. The runtime remains protected; recover it before starting new work." });
      try { state.websocket.close(1011, "Debug recovery required"); } catch {}
      throw error;
    }
    send(state.websocket, { type: "exit", ...result });
    try {
      state.websocket.close(1000, "Debug session ended");
    } catch {}
    sessions.delete(state.sessionId);
  }
  function close() {
    return lifecycle.drain(async () => {
      await Promise.all([...sessions.values()].map(state => finish(state, { code: 130, reason: "service_maintenance" })));
      await closeWebSockets(wss);
    }).finally(() => { if (!journalClosed) { closedJournalCount = journal.count(); journalClosed = true; journal.close(); } });
  }
  let journalClosed = false, closedJournalCount = 0;
  return {
    handler,
    handleUpgrade,
    close,
    status: () => ({
      active: [...sessions.values()].filter(state => !state.closed).length,
      recoveryRequired: Math.max(0, (journalClosed ? closedJournalCount : journal.count()) - [...sessions.values()].filter(state => !state.closed).length),
      ...lifecycle.status(),
      maxSessions,
      maxOwnerSessions,
      sandbox: sandbox.kind,
      sandboxReady: sandbox.ready,
    }),
  };
}

function writeDap(state, message, onFailure, onAdmit) {
  const body = JSON.stringify(message);
  const frame = `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`, bytes = Buffer.byteLength(frame);
  if (state.pendingWrites.size >= MAX_PENDING_INPUT_WRITES || state.pendingBytes + bytes > MAX_PENDING_INPUT_BYTES) return false;
  let complete;
  const pending = new Promise(resolve => { complete = resolve; });
  state.pendingWrites.add(pending); state.pendingBytes += bytes;
  let settled = false;
  const finish = error => {
    if (settled) return;
    settled = true;
    if (error) onFailure();
    state.pendingWrites.delete(pending); state.pendingBytes -= bytes; complete();
  };
  try {
    onAdmit();
    state.child.stdin.write(frame, finish);
  } catch {
    finish(true);
  }
  return true;
}
async function waitForPendingDebugWrites(state) {
  let timer;
  try {
    await Promise.race([Promise.all([...state.pendingWrites]), new Promise((_, reject) => { timer = setTimeout(() => { state.inputUnconfirmed = true; reject(fault("Debug request delivery is unconfirmed.", "debug_input_unconfirmed")); }, 4000); })]);
  } finally { clearTimeout(timer); }
}
async function waitForExitedStreams(exited) {
  let timer;
  try {
    await Promise.race([exited, new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error("Debug adapter streams did not close; recovery is retained."), { code: "child_exit_timeout" })), 4000); })]);
  } finally { clearTimeout(timer); }
}
export function run(launch, timeout) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(launch.command, launch.args, {
      cwd: launch.cwd,
      env: launch.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    let output = "", processExited = false, cleanupTimer;
    child.on("exit", () => { processExited = true; });
    for (const stream of [child.stdout, child.stderr]) {
      // Each pipe needs its own streaming decoder: UTF-8 characters can
      // span chunks and compiler plans may contain non-ASCII source paths.
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => {
        if (output.length < MAX_MESSAGE) output += chunk.slice(0, MAX_MESSAGE - output.length);
      });
    }
    const timer = setTimeout(() => {
      if (processExited) {
        reject(fault("The compiler exited but its output streams remain open; recovery is retained.", "debug_compiler_unconfirmed"));
        return;
      }
      try {
        if (child.pid && process.platform !== "win32")
          process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {}
      cleanupTimer = setTimeout(() => reject(fault("Compiler cleanup is unconfirmed; recovery is retained.", "debug_compiler_unconfirmed")), 4000);
    }, timeout);
    child.on("error", error => { clearTimeout(timer); clearTimeout(cleanupTimer); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      clearTimeout(cleanupTimer);
      resolveRun({ code: code ?? 124, output });
    });
  });
}
async function ensureRoot(root) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  return root;
}
function validArgs(value) {
  return Array.isArray(value)
    ? value
        .filter((item) => typeof item === "string" && item.length <= 1024)
        .slice(0, 64)
    : [];
}
function safePath(value) {
  return isWorkspacePath(value);
}
function debugLanguage(value) {
  const extension = extname(value).toLowerCase();
  if (extension === ".py") return "python";
  if (extension === ".rs") return "rust";
  if (extension === ".go") return "go";
  if ([".js", ".mjs", ".cjs"].includes(extension)) return "node";
  if (extension === ".c") return "c";
  if ([".cpp", ".cc", ".cxx"].includes(extension)) return "cpp";
  return null;
}
function containerDebugLanguage(language) {
  return (
    language === "python" ||
    language === "rust" ||
    language === "go" ||
    language === "node"
  );
}
async function resolveToolchain(language, options) {
  if (language === "python") {
    const root =
        options.pythonRoot ||
        process.env.YNX_CODE_DEBUGPY_ROOT ||
        DEFAULT_DEBUGPY_ROOT,
      executable =
        options.pythonPath ||
        join(
          root,
          process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
        );
    try {
      await access(executable, fsConstants.X_OK);
    } catch {
      return null;
    }
    return {
      // Preserve the venv launcher path: resolving its Python symlink would
      // discard pyvenv.cfg and make the pinned debugpy package unreachable.
      adapter: executable,
      adapterArgs: ["-m", "debugpy.adapter"],
      adapterId: "debugpy",
      readOnlyBinds: [{ host: await realpath(root), guest: "/ynx-debugpy" }],
    };
  }
  const compiler =
      options.compilerPath ||
      (await resolveExecutable(
        language === "c" ? ["clang", "gcc"] : ["clang++", "g++"],
      )),
    adapter =
      options.adapterPath ||
      (await resolveExecutable(["lldb-dap-18", "lldb-dap", "lldb-vscode"]));
  return compiler && adapter
    ? {
        compiler,
        adapter,
        adapterArgs: [],
        adapterId: "lldb-dap",
        readOnlyBinds: [],
      }
    : null;
}
async function compilerPlatformArgs() {
  if (process.platform !== "darwin") return [];
  try {
    const { stdout } = await execFileAsync(
      "/usr/bin/xcrun",
      ["--sdk", "macosx", "--show-sdk-path"],
      { timeout: 5_000, maxBuffer: 16 * 1024 },
    );
    const sdk = stdout.trim();
    if (
      !isMacSdkPath(sdk)
    )
      return [];
    await access(sdk);
    return ["-isysroot", sdk];
  } catch {
    return [];
  }
}
export function isMacSdkPath(sdk) {
  return typeof sdk === "string" && /^\/(?:Library\/Developer|Applications\/Xcode\.app\/Contents\/Developer)\/[A-Za-z0-9_./+-]+\.sdk$/.test(sdk) && !sdk.includes("..");
}
function validId(value) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,160}$/.test(value);
}
function validRuntimeId(value) {
  return typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
}
function sameOrigin(request) {
  try {
    const origin = new URL(String(request.headers.origin || "")),
      host = String(
        request.headers["x-forwarded-host"] || request.headers.host || "",
      )
        .split(",")[0]
        .trim();
    return (
      origin.host === host &&
      (request.headers["sec-fetch-site"] === undefined ||
        request.headers["sec-fetch-site"] === "same-origin")
    );
  } catch {
    return false;
  }
}
function reject(socket) {
  socket.write(
    "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
  );
  socket.destroy();
}
function send(websocket, value) {
  if (websocket.readyState === 1) websocket.send(JSON.stringify(value));
}
function bounded(value, fallback, min, max) {
  const number = Number(value || fallback);
  return Number.isInteger(number) && number >= min && number <= max
    ? number
    : fallback;
}
function fault(message, code) {
  return Object.assign(new Error(message), { code });
}
