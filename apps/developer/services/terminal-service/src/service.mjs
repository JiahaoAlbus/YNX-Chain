import { createTerminalLifecycle } from "./lifecycle.mjs";
import { createTerminalStopReceipts } from "./stop-receipts.mjs";
import { createLocalReservations } from "./local-reservations.mjs";
import { closeWebSockets, waitForExit } from "../../workspace-agent/src/session-lifecycle.mjs";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, realpath, rm, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createRequire } from "node:module";
import { spawn as spawnPty } from "node-pty";
import { WebSocketServer } from "ws";
import { detectSandbox, resolveExecutable, sandboxLaunch } from "../../workspace-agent/src/sandbox.mjs";
import { materializeSnapshot, readTextSnapshot } from "../../workspace-agent/src/workspace-files.mjs";

const PROTOCOL = "ynx-code-terminal-v1",
  MAX_INPUT = 64 * 1024,
  MAX_REPLAY = 256 * 1024,
  MAX_FILES = 256,
  MAX_BYTES = 2 * 1024 * 1024;

export function createTerminalService(options) {
  const { workspaceStore, ownerForRequest, containerTerminalBroker, environmentService } = options,
    sandbox = detectSandbox(options),
    root = options.root || join(tmpdir(), "ynx-code-terminals"),
    maxSessions = bounded(options.maxSessions, 16, 1, 256),
    maxOwnerSessions = bounded(options.maxOwnerSessions, 2, 1, 8),
    idleMs = bounded(options.idleMs, 15 * 60_000, 10_000, 60 * 60_000),
    hardMs = bounded(options.hardMs, 60 * 60_000, 30_000, 4 * 60 * 60_000),
    clock = options.clock || {
      now: () => Date.now(),
      setInterval,
      clearInterval,
      setTimeout,
      clearTimeout,
    },
    journal = typeof workspaceStore.nativeJournalDatabase === "function" ? workspaceStore.nativeJournalDatabase() : undefined,
    stopReceipts = journal ? createTerminalStopReceipts(journal) : undefined,
    localReservations = journal ? createLocalReservations(journal) : undefined,
    wss = new WebSocketServer({ noServer: true, maxPayload: MAX_INPUT }),
    sessions = new Map(), completedStops = new Map(), startingByOwner = new Map(), startingByProject = new Map();
  let pendingStarts = 0;
  async function handler(request, response) {
    const url = new URL(request.url, `http://${request.headers.host || "127.0.0.1"}`),
      stopMatch = url.pathname.match(/^\/runtime\/terminals\/([0-9a-f-]{36})$/);
    if (url.pathname !== "/runtime/terminals" && !stopMatch) return false;
    const owner = ownerForRequest(request);
    if (!owner)
      return json(response, 401, {
        error: "A signed workspace session is required.",
        code: "workspace_session_required",
      });
    if (url.pathname === "/runtime/terminals" && request.method === "GET") {
      const projectId = url.searchParams.get("projectId");
      if (projectId !== null && !/^[A-Za-z0-9_-]{1,160}$/.test(projectId))
        return json(response, 400, {
          error: "Invalid project ID.",
          code: "invalid_project_id",
        });
      const recovered = (containerTerminalBroker?.recoverableTerminals?.(owner) || []).filter(value => !sessions.has(value.sessionId) && (!projectId || value.projectId === projectId));
      let local;
      try { local = (localReservations?.list(owner) || []).filter(value => !sessions.has(value.sessionId) && (!projectId || value.projectId === projectId)); }
      catch { return json(response, 503, { code: 'terminal_recovery_invalid', error: 'The local terminal recovery record is unreadable and remains retained.' }); }
      const terminals = [...sessions.values()].filter((state) => state.owner === owner && (!projectId || state.projectId === projectId)).map(publicSession).concat(recovered, local);
      return json(response, 200, { protocolVersion: PROTOCOL, terminals });
    }
    if (stopMatch && request.method === "DELETE") {
      let state = sessions.get(stopMatch[1]);
      const completed = completedStops.get(stopMatch[1]);
      let durable;
      try { durable = !state ? stopReceipts?.find(owner, stopMatch[1]) : undefined; }
      catch { return json(response, 503, { code: "terminal_stop_receipt_invalid", stopped: false, error: "The original terminal stop receipt is unreadable and remains retained." }); }
      if (durable) return json(response, 200, { protocolVersion: PROTOCOL, stopped: durable.session, workspaceRevision: durable.revision, durable: true, ...(durable.seal ? { inputSeal: durable.seal } : {}) });
      if (!state && completed?.owner === owner)
        return json(response, 200, { protocolVersion: PROTOCOL, stopped: stopMatch[1], ...(completed.inputSeal ? { inputSeal: completed.inputSeal } : {}) });
      if (!state) {
        try {
          if (localReservations?.hasSession(owner, stopMatch[1])) return json(response, 503, { code: 'terminal_original_unavailable', stopped: false, error: 'The original local terminal is unavailable. Its workspace location and unconfirmed operation remain recorded for recovery.' });
        } catch { return json(response, 503, { code: 'terminal_recovery_invalid', stopped: false, error: 'The local terminal recovery record is unreadable and remains retained.' }); }
      }
      if (!state && containerTerminalBroker?.resumeContainerTerminal && containerTerminalBroker.recoverableTerminals?.(owner).some(value => value.sessionId === stopMatch[1])) {
        let workspace;
        try {
          // Admit local recovery storage before reserving the remote lease.
          // A scratch failure must not strand a newly acquired runtime lock.
          workspace = await mkdtemp(join(await ensureRoot(root), "terminal-recovery-"));
          const resumed = await containerTerminalBroker.resumeContainerTerminal({ owner, sessionId: stopMatch[1] });
          if (resumed) {
            state = { owner, sessionId: stopMatch[1], ...resumed, workspace, terminal: { kill() {} }, exited: Promise.resolve(), closed: true, startedAt: clock.now(), lastInput: clock.now(), replayBytes: 0 };
            sessions.set(state.sessionId, state);
          } else { await rm(workspace, { recursive: true, force: true }); }
        } catch (error) {
          if (workspace && !state) await rm(workspace, { recursive: true, force: true });
          return json(response, error.status || 503, { code: error.code || "terminal_recovery_required", stopped: false, error: error.message });
        }
      }
      if (!state || state.owner !== owner)
        return json(response, 404, {
          error: "Terminal session was not found.",
          code: "terminal_session_not_found",
        });
      const result = await finish(state, { exitCode: 130, signal: 15, reason: "api_stop" });
      if (!result.ok) return json(response, 503, {
        code: result.error.code || "terminal_cleanup_failed", stopped: false,
        error: result.error.code === "terminal_descendant_unconfirmed"
          ? "Terminal descendants could not be verified. The original workspace is retained; its processes and changes require recovery before restarting this runtime."
          : "Terminal shutdown or workspace synchronization was not completed. Recovery data is retained; inspect it before restarting this runtime.",
      });
      return json(response, 200, {
        protocolVersion: PROTOCOL,
        stopped: stopMatch[1],
        ...(state.inputSeal ? { inputSeal: state.inputSeal.token } : {}),
      });
    }
    return json(response, 405, {
      error: "Method not allowed.",
      code: "method_not_allowed",
    });
  }
  const lifecycle = createTerminalLifecycle();
  function handleUpgrade(request, socket, head) {
    const url = new URL(request.url, `http://${request.headers.host || "127.0.0.1"}`);
    if (url.pathname !== "/runtime/terminals") return false;
    const owner = ownerForRequest(request),
      projectId = url.searchParams.get("projectId"),
      runtimeId = url.searchParams.get("runtimeId"),
      sessionId = url.searchParams.get("sessionId"),
      handoff = url.searchParams.get("handoff"),
      existing = sessionId ? sessions.get(sessionId) : undefined,
      reconnecting = Boolean(existing && existing.owner === owner && existing.projectId === projectId && existing.runtimeId === runtimeId);
    if (!lifecycle.accepting() || !owner || !/^[A-Za-z0-9_-]{1,160}$/.test(projectId || "") || (runtimeId !== null && !/^(?:ssh-)?[a-f0-9]{24}$/.test(runtimeId)) || (sessionId !== null && !/^[0-9a-f-]{36}$/.test(sessionId)) || (handoff !== null && (!reconnecting || !/^[0-9a-f-]{36}$/.test(handoff) || existing?.inputHandoff?.token !== handoff)) || (reconnecting && existing?.inputHandoff && handoff !== existing.inputHandoff.token) || (sessionId !== null && !reconnecting) || !sameOrigin(request) || request.headers["sec-websocket-protocol"] !== PROTOCOL || (!reconnecting && runtimeId ? !containerTerminalBroker : !reconnecting && !sandbox.ready) || (!reconnecting && sessions.size + pendingStarts >= maxSessions) || (!reconnecting && [...sessions.values()].filter((value) => value.owner === owner).length + (startingByOwner.get(owner) || 0) >= maxOwnerSessions)) {
      reject(socket);
      return true;
    }
    let reserved = !reconnecting;
    const projectKey = JSON.stringify([owner, projectId]);
    if (reserved) {
      pendingStarts++; startingByOwner.set(owner, (startingByOwner.get(owner) || 0) + 1);
      startingByProject.set(projectKey, (startingByProject.get(projectKey) || 0) + 1);
    }
    const releaseAdmission = () => {
      if (!reserved) return;
      reserved = false; pendingStarts--;
      const count = startingByOwner.get(owner) - 1;
      if (count) startingByOwner.set(owner, count); else startingByOwner.delete(owner);
      const projectCount = startingByProject.get(projectKey) - 1;
      if (projectCount) startingByProject.set(projectKey, projectCount); else startingByProject.delete(projectKey);
    };
    socket.once('close', releaseAdmission);
    try {
      wss.handleUpgrade(request, socket, head, (websocket) => {
        socket.off('close', releaseAdmission);
        wss.emit("connection", websocket, request, { owner, projectId, runtimeId, sessionId, handoff, releaseAdmission });
      });
    } catch (error) { socket.off('close', releaseAdmission); releaseAdmission(); throw error; }
    return true;
  }
  wss.on("connection", (websocket, _request, identity) =>
    lifecycle.start(() => start(websocket, identity)).catch((error) => {
      send(websocket, {
        type: "error",
        code: error.code || "terminal_start_failed",
        message: error.message || "Terminal could not start.",
      });
      websocket.close(1011, "Terminal start failed");
    }).finally(identity.releaseAdmission),
  );
  async function start(websocket, { owner, projectId, runtimeId, sessionId: requestedSessionId, handoff }) {
    const assertConnected = () => {
      if (websocket.readyState !== websocket.OPEN) throw fault("Terminal connection closed before startup completed.", "terminal_start_disconnected");
    };
    assertConnected();
    if (requestedSessionId) {
      const state = sessions.get(requestedSessionId);
      if (!state) throw fault("Terminal session was not found.", "terminal_session_not_found");
      if (state.closed) throw fault("This terminal is stopping or needs recovery. Use Stop to retry synchronization.", "terminal_recovery_required");
      if ((handoff !== null && state.inputHandoff?.token !== handoff) || (state.inputHandoff && state.inputHandoff.token !== handoff)) throw fault("Terminal handoff is no longer valid.", "terminal_handoff_invalid");
      const historyContinued = handoff !== null;
      if (historyContinued) state.inputHandoff = undefined;
      try {
        state.websocket?.close(4001, "Terminal reattached");
      } catch {}
      state.websocket = null;
      attach(state, websocket, true, historyContinued);
      return;
    }
    const snapshot = workspaceStore.get(owner, projectId);
    if (!snapshot) throw fault("Workspace was not found.", "workspace_not_found");
    localReservations?.assertAvailable(owner, projectId);
    workspaceStore.assertWritable?.(owner, projectId);
    const sessionId = randomUUID(),
      sessionRoot = await mkdtemp(join(await ensureRoot(root), "terminal-")),
      workspace = await realpath(sessionRoot);
    await mkdir(join(workspace, ".tmp"), { mode: 0o700 });
    await mkdir(join(workspace, ".ynx-build"), { mode: 0o700 });
    let remote, launched, state, localReservation = false;
    try {
      const resolvedEnvironment = environmentService ? await environmentService.resolve(owner, projectId) : { revision: 0, environment: {} };
      assertConnected();
      if (runtimeId)
        remote = await containerTerminalBroker.openTerminal({
          owner,
          runtimeId,
          projectId,
          snapshot,
          sessionId,
          environment: resolvedEnvironment.environment,
        });
      else {
        await materializeSnapshot(workspace, snapshot);
      }
      const shell = remote ? null : await resolveExecutable(process.platform === "darwin" ? ["zsh", "bash", "sh"] : ["bash", "sh"]);
      if (!remote && !shell) throw fault("No approved shell is installed.", "shell_unavailable");
      await ensurePtyHelper();
      assertConnected();
      workspaceStore.assertWritable?.(owner, projectId);
      const current = workspaceStore.get(owner, projectId);
      if (!current || current.revision !== snapshot.revision)
        throw fault("The workspace changed while terminal startup was being prepared. Start the terminal again to use the current version.", "revision_conflict");
      if (!remote && localReservations) {
        localReservations.reserve(owner, projectId, sessionId, basename(workspace));
        localReservation = true;
      }
      const launch =
          remote?.launch ||
          sandboxLaunch({
            sandbox,
            workspace,
            command: shell,
            args: ["-l"],
            writeWorkspace: true,
          }),
        terminal = spawnPty(launch.command, launch.args, {
          name: "xterm-256color",
          cols: 100,
          rows: 28,
          cwd: launch.cwd,
          env: {
            ...launch.env,
            ...(!remote ? resolvedEnvironment.environment : {}),
            TERM: "xterm-256color",
            COLORTERM: "truecolor",
          },
        });
      launched = terminal;
      state = {
        owner,
        projectId,
        runtimeId,
        sessionId,
        workspace,
        snapshot,
        remote,
        localReservation,
        terminal,
        websocket,
        sequence: 0,
        startedAt: clock.now(),
        environmentRevision: resolvedEnvironment.revision,
        replay: [],
        replayBytes: 0,
        replayTruncated: false,
        lastInput: clock.now(),
        closed: false,
      };
      sessions.set(sessionId, state);
      let resolveExit;
      state.exited = new Promise(resolve => { resolveExit = resolve; });
      terminal.onExit(({ exitCode, signal }) => {
        state.processExited = true;
        resolveExit(); finish(state, { exitCode, signal });
      });
      terminal.onData((data) => {
        remember(state, data);
        send(state.websocket, {
          type: "output",
          sequence: ++state.sequence,
          data,
        });
      });
      state.idle = clock.setInterval(
        () => {
          if (clock.now() - state.lastInput > idleMs)
            finish(state, {
              exitCode: 124,
              signal: 15,
              reason: "idle_timeout",
            });
        },
        Math.min(30_000, idleMs),
      );
      state.hard = clock.setTimeout(
        () =>
          finish(state, {
            exitCode: 124,
            signal: 15,
            reason: "lifetime_limit",
          }),
        hardMs,
      );
      if (state.closed) {
        clock.clearInterval(state.idle); clock.clearTimeout(state.hard);
        throw fault("Terminal exited before startup completed.", "terminal_start_exited");
      }
      attach(state, websocket, false);
    } catch (error) {
      // Once a PTY exists, neither its workspace nor a remote runtime can be
      // discarded merely because later initialization failed.
      if (launched) {
        if (state?.exited) {
          const stopped = await finish(state, { exitCode: 1, reason: "startup_failure" });
          if (stopped.ok) throw error;
        }
        throw Object.assign(new Error("Terminal startup failed after the process was launched. Its workspace requires recovery.", { cause: error }), { code: "interactive_cleanup_failed" });
      }
      if (localReservation) throw Object.assign(new Error("Terminal launch could not be confirmed. Its workspace requires recovery.", { cause: error }), { code: "interactive_cleanup_failed" });
      try { await remote?.release(); }
      catch (cleanupError) { throw Object.assign(cleanupError, { code: "interactive_cleanup_failed" }); }
      await rm(workspace, { recursive: true, force: true });
      throw error;
    }
  }
  function attach(state, websocket, reconnected, historyContinued = false) {
    state.websocket = websocket;
    state.lastInput = clock.now();
    send(websocket, {
      type: "ready",
      protocolVersion: PROTOCOL,
      sessionId: state.sessionId,
      reconnected,
      inputReceipts: true,
      inputSealSupported: true,
      reattachHandoffSupported: true,
      historyContinued,
      inputSealed: Boolean(state.inputSeal),
      cwd: "/workspace",
      sandbox: state.remote?.launch.sandbox || {
        kind: sandbox.kind,
        network: false,
        writableRoot: "workspace",
      },
    });
    if (reconnected && state.replay.length)
      send(websocket, {
        type: "replay",
        sequence: state.sequence,
        data: state.replay.join(""),
        truncated: state.replayTruncated === true,
      });
    websocket.on("message", (raw) => message(state, websocket, raw));
    websocket.on("close", () => detach(state, websocket));
    websocket.on("error", () => detach(state, websocket));
  }
  function detach(state, websocket) {
    if (!state.closed && state.websocket === websocket) {
      state.websocket = null;
      state.lastInput = clock.now();
    }
  }
  function message(state, websocket, raw) {
    if (!lifecycle.accepting() || state.closed || state.websocket !== websocket) return;
    state.lastInput = clock.now();
    let value;
    try {
      value = JSON.parse(String(raw));
    } catch {
      return send(state.websocket, {
        type: "error",
        code: "invalid_terminal_message",
        message: "Terminal messages must be JSON.",
      });
    }
    if (!value || typeof value !== "object" || Array.isArray(value))
      return send(state.websocket, {
        type: "error",
        code: "invalid_terminal_message",
        message: "Terminal messages must be JSON objects.",
      });
    if (value.type === "prepare-reattach" && Object.keys(value).length === 1) {
      if (state.inputSeal || (state.inputHandoff && state.inputHandoff.websocket !== websocket)) return send(websocket, { type: "error", code: "terminal_input_sealed", message: "Terminal input is already frozen." });
      state.inputHandoff ||= { token: randomUUID(), websocket };
      return send(websocket, { type: "reattach-prepared", sessionId: state.sessionId, handoff: state.inputHandoff.token });
    }
    if (value.type === "seal-input" && Object.keys(value).length === 1) {
      if (state.inputHandoff) return send(websocket, { type: "error", code: "terminal_input_sealed", message: "Terminal reattachment is already prepared." });
      if (state.inputSeal && state.inputSeal.websocket !== websocket)
        return send(websocket, { type: "error", code: "terminal_input_sealed", message: "The original terminal input is already sealed by another connection." });
      state.inputSeal ||= { token: randomUUID(), websocket };
      return send(websocket, { type: "input-sealed", sessionId: state.sessionId, inputSeal: state.inputSeal.token });
    }
    if (value.type === "input" && typeof value.data === "string" && Buffer.byteLength(value.data) <= MAX_INPUT && (value.inputId === undefined || Number.isSafeInteger(value.inputId) && value.inputId > 0)) {
      if (state.inputSeal || state.inputHandoff) return send(websocket, { type: "error", code: "terminal_input_sealed", message: "Terminal input is frozen for handoff or stopping." });
      try { state.terminal.write(value.data); }
      catch {
        return send(state.websocket, { type: "error", code: "terminal_input_unknown", message: "Terminal input could not be confirmed. Inspect the original session before sending it again." });
      }
      // This acknowledges only handoff to node-pty, not execution or reading
      // by the program inside the terminal.
      if (value.inputId !== undefined) send(state.websocket, { type: "input-accepted", inputId: value.inputId });
    }
    else if (value.type === "resize" && Number.isInteger(value.cols) && Number.isInteger(value.rows) && value.cols >= 20 && value.cols <= 400 && value.rows >= 5 && value.rows <= 200) state.terminal.resize(value.cols, value.rows);
    else if (value.type === "close") finish(state, { exitCode: 130, signal: 15, reason: "client_close" });
    else
      send(state.websocket, {
        type: "error",
        code: "invalid_terminal_message",
        message: "Unsupported terminal operation.",
      });
  }
  function finish(state, result) {
    // Retry only a settled failure. Keep the concurrent finish promise shared,
    // and retain each immutable recovery receipt from preceding attempts.
    if (state.finishResult?.ok === false && !state.released) {
      state.finishPromise = undefined;
      state.finishResult = undefined;
    }
    const promise = lifecycle.finish(state, () => performFinish(state, result));
    promise.then(value => { state.finishResult = value; });
    return promise;
  }
  async function performFinish(state, result) {
    clock.clearInterval(state.idle);
    clock.clearTimeout(state.hard);
    let recoveryPayload, syncError, savedRevision, stage = "stop";
    try {
      // node-pty signals the numeric PID directly. Once its exit event has
      // arrived, that PID is no longer evidence of this original process.
      // A timeout also needs a durable recovery record, not just an in-memory
      // failure that disappears if this service restarts.
      if (!state.processExited) await waitForExit(state.exited, signal => { try { state.terminal.kill(signal); } catch {} });
      if (!state.remote) throw fault("The local terminal descendant lifecycle is unconfirmed. The original workspace is retained.", "terminal_descendant_unconfirmed");
      // A reaped SSH/LXD client is not evidence that detached remote writers
      // have stopped. Do not acknowledge or overwrite a partial snapshot.
      if (state.remote) {
        if (!state.remote.assertStopped) throw fault("Remote terminal writers need verified recovery.", "remote_terminal_recovery_required");
        await state.remote.assertStopped();
      }
      stage = "collect";
      const { revision: _revision, updatedAt: _updatedAt, replayed: _replayed, ...baseSnapshot } = state.snapshot,
        remotePayload = state.remote ? await state.remote.collect() : null,
        files = remotePayload?.files,
        open = files ? (state.snapshot.open || []).filter((path) => Object.hasOwn(files, path)) : undefined,
        payload = remotePayload
          ? {
              ...baseSnapshot,
              ...remotePayload,
              open,
              active: Object.hasOwn(files, state.snapshot.active) ? state.snapshot.active : open[0] || Object.keys(files)[0] || "",
            }
          : await readTextSnapshot(state.workspace, baseSnapshot);
      recoveryPayload = payload;
      stage = "persist";
      const saved = workspaceStore.put(state.owner, state.projectId, {
        expectedRevision: state.snapshot.revision,
        idempotencyKey: `terminal-${state.sessionId}`,
        payload,
      });
      if (!Number.isSafeInteger(saved.revision) || saved.revision < 1) throw fault("Terminal snapshot revision is invalid.", "workspace_sync_failed");
      savedRevision = saved.revision;
      await state.remote?.acknowledgeSnapshot?.();
      send(state.websocket, {
        type: "workspace-synced",
        revision: saved.revision,
      });
    } catch (error) {
      syncError = error;
      state.remote?.markRecovery?.();
      // Keep service-written records outside the user-writable mount. A file
      // or link created by the terminal must never choose our recovery target.
      const recoveryRoot = join(root, ".recovery");
      await mkdir(recoveryRoot, { recursive: true, mode: 0o700 });
      const recovery = await open(join(recoveryRoot, `${state.sessionId}-${randomUUID()}.json`), "wx", 0o600);
      try { await recovery.writeFile(JSON.stringify({ owner: state.owner, projectId: state.projectId, runtimeId: state.runtimeId, expectedRevision: state.snapshot.revision, sessionId: state.sessionId, workspaceDirectory: basename(state.workspace), payload: recoveryPayload || null, reason: error.code || "workspace_sync_failed", stage })); await recovery.sync(); }
      finally { await recovery.close(); }
      const directory = await open(recoveryRoot, "r");
      try { await directory.sync(); } finally { await directory.close(); }
      const parent = await open(root, "r");
      try { await parent.sync(); } finally { await parent.close(); }
      // A null payload is not a backup of remote edits. Keep its durable guard.
      if (recoveryPayload) await state.remote?.acknowledgeSnapshot?.();
      send(state.websocket, {
        type: "workspace-sync-conflict",
        code: error.code || "workspace_sync_failed",
        stage, retryable: stage !== "persist",
        message: recoveryPayload
          ? "Terminal changes could not be synchronized. Recovery data is retained; inspect it before restarting this runtime."
          : "Terminal changes could not be collected. The original workspace is retained; its processes and changes require recovery before restarting this runtime.",
      });
    }
    if (syncError && !recoveryPayload) throw syncError;
    await state.remote?.release();
    state.released = true;
    const emitExit = () => {
      send(state.websocket, { type: "exit", code: result.exitCode, signal: result.signal, reason: result.reason });
      try { state.websocket?.close(1000, "Terminal exited"); } catch {}
    };
    if (syncError) { emitExit(); throw syncError; } // Retain private workspace and recovery payload.
    try { await rm(state.workspace, { recursive: true, force: true }); }
    catch (cause) {
      send(state.websocket, { type: "error", code: "terminal_cleanup_failed", message: "Terminal cleanup is unconfirmed. The original session remains in recovery." });
      try { state.websocket?.close(1011, "Terminal cleanup failed"); } catch {}
      throw Object.assign(new Error("Terminal cleanup is unconfirmed.", { cause }), { code: "terminal_cleanup_failed" });
    }
    if (state.localReservation) localReservations.complete(state.owner, state.projectId, state.sessionId, () => stopReceipts.record(state.owner, state.projectId, state.sessionId, savedRevision, state.inputSeal?.token));
    else if (stopReceipts) stopReceipts.record(state.owner, state.projectId, state.sessionId, savedRevision, state.inputSeal?.token);
    sessions.delete(state.sessionId);
    // This bounded receipt exists only in this running service. A missing
    // receipt after restart or eviction remains unknown, never proof of stop.
    completedStops.set(state.sessionId, { owner: state.owner, ...(state.inputSeal ? { inputSeal: state.inputSeal.token } : {}) });
    if (completedStops.size > 256) completedStops.delete(completedStops.keys().next().value);
    emitExit();
  }
  function remember(state, data) {
    let value = data,
      bytes = Buffer.byteLength(value);
    if (bytes > MAX_REPLAY) {
      state.replayTruncated = true;
      const buffer = Buffer.from(value);
      value = buffer
        .subarray(buffer.length - MAX_REPLAY)
        .toString("utf8")
        .replace(/^\uFFFD/, "");
      bytes = Buffer.byteLength(value);
      state.replay.length = 0;
      state.replayBytes = 0;
    }
    state.replay.push(value);
    state.replayBytes += bytes;
    while (state.replayBytes > MAX_REPLAY && state.replay.length > 1) {
      state.replayTruncated = true;
      state.replayBytes -= Buffer.byteLength(state.replay.shift());
    }
  }
  function close() {
    return lifecycle.drain(async () => {
      await Promise.all([...sessions.values()].map(state => finish(state, { exitCode: 130, signal: 15, reason: "service_maintenance" })));
      await closeWebSockets(wss);
    });
  }
  return {
    handler,
    handleUpgrade,
    close,
    assertProjectQuiescent(owner, projectId) {
      if (startingByProject.has(JSON.stringify([owner, projectId])) || [...sessions.values()].some(state => state.owner === owner && state.projectId === projectId))
        throw Object.assign(new Error("Stop and synchronize this project's terminal before launching the native IDE."), { code: "core_project_busy", status: 409 });
      localReservations?.assertAvailable(owner, projectId);
      containerTerminalBroker?.assertProjectQuiescent?.(owner, projectId);
    },
    status: () => ({
      active: [...sessions.values()].filter(state => !state.closed).length,
      recoveryRequired: [...sessions.values()].filter(state => state.closed).length,
      ...lifecycle.status(),
      maxSessions,
      sandbox: sandbox.kind,
      sandboxReady: sandbox.ready,
    }),
  };
}

function publicSession(state) {
  return {
    sessionId: state.sessionId,
    projectId: state.projectId,
    runtimeId: state.runtimeId,
    status: state.closed ? "recovery" : state.websocket ? "attached" : "detached",
    startedAt: new Date(state.startedAt).toISOString(),
    lastActivityAt: new Date(state.lastInput).toISOString(),
    replayBytes: state.replayBytes,
    environmentRevision: state.environmentRevision,
  };
}
function json(response, status, value) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(value));
  return true;
}

async function ensureRoot(root) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  return root;
}
function sameOrigin(request) {
  try {
    const origin = new URL(String(request.headers.origin || "")),
      host = String(request.headers["x-forwarded-host"] || request.headers.host || "")
        .split(",")[0]
        .trim();
    return origin.host === host && (request.headers["sec-fetch-site"] === undefined || request.headers["sec-fetch-site"] === "same-origin");
  } catch {
    return false;
  }
}
function reject(socket) {
  socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  socket.destroy();
}
function send(websocket, value) {
  if (websocket?.readyState === 1) websocket.send(JSON.stringify(value));
}
function bounded(value, fallback, min, max) {
  const number = Number(value || fallback);
  return Number.isInteger(number) && number >= min && number <= max ? number : fallback;
}
function fault(message, code) {
  return Object.assign(new Error(message), { code });
}
async function ensurePtyHelper() {
  if (process.platform !== "darwin") return;
  const require = createRequire(import.meta.url),
    packageRoot = dirname(require.resolve("node-pty/package.json")),
    helper = join(packageRoot, "prebuilds", `darwin-${process.arch}`, "spawn-helper");
  await chmod(helper, 0o755);
}
