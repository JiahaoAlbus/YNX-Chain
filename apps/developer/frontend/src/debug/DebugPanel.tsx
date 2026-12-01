import { Bug, CircleStop, CornerUpLeft, Pause, Play, StepForward, Undo2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { boundedReadFetch, runtimeHealth } from "../runtime/client";
import { createDebugGeneration, debugStartTimedOut } from "./session-generation";
import { appendDebugLog, debugConfigurationComplete, debugResponseFailure } from "./response";
import { createDebugInspection, createVariableRequests, hasVariablePagingCounts, releaseFailedVariableRequest, variableRequestArguments } from "./inspection";
import { createBreakpointSync } from "./breakpoint-sync";
import { createControlRequest } from "./control-request";

type DapMessage = {
  seq?: number;
  type: string;
  command?: string;
  event?: string;
  request_seq?: number;
  success?: boolean;
  message?: string;
  body?: any;
};
type Frame = {
  id: number;
  name: string;
  line: number;
  column: number;
  source?: { path?: string; name?: string; workspacePath?: string };
};
type Variable = {
  name: string;
  value: string;
  type?: string;
  variablesReference: number;
  namedVariables?: number;
  indexedVariables?: number;
};
type BreakpointStatus = { id?: number; verified?: boolean; line?: number; message?: string };

export function DebugPanel({
  projectId,
  runtimeId,
  activePath,
  breakpoints,
  onStoppedLine,
}: {
  projectId: string;
  runtimeId?: string;
  activePath: string;
  breakpoints: number[];
  onStoppedLine: (line?: number, path?: string) => void;
}) {
  const socket = useRef<WebSocket | null>(null),
    generation = useRef(createDebugGeneration()),
    inspection = useRef(createDebugInspection()),
    breakpointSync = useRef(createBreakpointSync()),
    controlRequest = useRef(createControlRequest()),
    pausePending = useRef<{ lookup?: number; request?: number } | null>(null),
    desiredBreakpointFiles = useRef(new Map<string, number[]>()),
    variableRequests = useRef(createVariableRequests()),
    rootVariableCount = useRef(0),
    scopePending = useRef(new Set<number>()),
    scopeNames = useRef(new Map<number, string>()),
    stopInFlight = useRef(false),
    pagedReferences = useRef(new Set<number>()),
    sequence = useRef(1),
    currentProject = useRef(projectId),
    thread = useRef<number | undefined>(undefined),
    [state, setState] = useState<
      "idle" | "connecting" | "running" | "stopped" | "resuming" | "pausing" | "stopping" | "recovery" | "ended" | "error"
    >("idle"),
    [frames, setFrames] = useState<Frame[]>([]),
    [selectedFrame, setSelectedFrame] = useState<number | undefined>(undefined),
    [breakpointReady, setBreakpointReady] = useState(false),
    [breakpointFailed, setBreakpointFailed] = useState(false),
    [breakpointStatus, setBreakpointStatus] = useState<Record<string, { requested: number[]; values: BreakpointStatus[] }>>({}),
    [inspectionFailed, setInspectionFailed] = useState(false),
    [expression, setExpression] = useState(""),
    [evaluation, setEvaluation] = useState<string | undefined>(undefined),
    [evaluationPending, setEvaluationPending] = useState(false),
    [variables, setVariables] = useState<Variable[]>([]),
    [rootVariablesLimited, setRootVariablesLimited] = useState(false),
    [scopeMore, setScopeMore] = useState<Record<number, number>>({}),
    [variableChildren, setVariableChildren] = useState<Record<number, Variable[]>>({}),
    [variableMore, setVariableMore] = useState<Record<number, boolean>>({}),
    [variableLimited, setVariableLimited] = useState<Record<number, boolean>>({}),
    [expandedVariables, setExpandedVariables] = useState<Set<number>>(new Set()),
    [recoverySession, setRecoverySession] = useState<string | undefined>(undefined),
    [recoveryBusy, setRecoveryBusy] = useState(false),
    [log, setLog] = useState("");
  currentProject.current = projectId;
  desiredBreakpointFiles.current.set(activePath, [...breakpoints]);
  const breakpointKey = JSON.stringify([activePath, breakpoints]);
  const resetInspection = () => { inspection.current.reset(); variableRequests.current.reset(); pagedReferences.current.clear(); scopePending.current.clear(); scopeNames.current.clear(); rootVariableCount.current = 0; setInspectionFailed(false); setEvaluation(undefined); setEvaluationPending(false); setScopeMore({}); setVariableChildren({}); setVariableMore({}); setVariableLimited({}); setRootVariablesLimited(false); setExpandedVariables(new Set()); };
  const supported = /\.(c|cpp|cc|cxx|py|rs|go|js|mjs|cjs)$/i.test(activePath),
    python = /\.py$/i.test(activePath),
    rust = /\.rs$/i.test(activePath),
    go = /\.go$/i.test(activePath),
    node = /\.(js|mjs|cjs)$/i.test(activePath),
    containerRequired = python || rust || go || node;
  useEffect(
    () => {
      setState("idle"); setFrames([]); setVariables([]); setExpression(""); setEvaluation(undefined); setEvaluationPending(false); setRecoverySession(undefined); setRecoveryBusy(false); setBreakpointStatus({}); setBreakpointReady(false); setBreakpointFailed(false); thread.current = undefined;
      return () => {
        generation.current.invalidate();
        controlRequest.current.reset();
        pausePending.current = null;
        breakpointSync.current.reset();
        inspection.current.reset();
        variableRequests.current.reset();
        socket.current?.close();
        socket.current = null;
        onStoppedLine();
      };
    },
    [projectId, runtimeId],
  );
  useEffect(() => {
    if (state !== "stopping") return;
    const timer = setTimeout(() => { setState("recovery"); setLog(value => appendDebugLog(value, "Debug cleanup is unconfirmed; the original session remains protected.\n")); }, 15_000);
    return () => clearTimeout(timer);
  }, [state]);
  useEffect(() => {
    if (state !== "resuming" && state !== "pausing") return;
    const timer = setTimeout(() => setLog(value => appendDebugLog(value, "The debug control result is unconfirmed. Stop the original session if it cannot be recovered.\n")), 15_000);
    return () => clearTimeout(timer);
  }, [state]);
  useEffect(() => {
    if (!breakpointReady || !["connecting", "running", "stopped"].includes(state) || socket.current?.readyState !== WebSocket.OPEN || stopInFlight.current) return;
    flushBreakpoints();
  }, [breakpointReady, breakpointKey, state]);
  useEffect(() => {
    if (state !== "connecting") return;
    const timer = setTimeout(() => {
      const message = debugStartTimedOut(socket.current !== null, () => generation.current.invalidate());
      setState("error"); setLog(value => appendDebugLog(value, `${message}\n`));
    }, 60_000);
    return () => clearTimeout(timer);
  }, [state]);
  const request = (command: string, args: Record<string, unknown> = {}) => {
    const id = sequence.current++;
    socket.current?.send(
      JSON.stringify({
        type: "dap",
        message: { seq: id, type: "request", command, arguments: args },
      }),
    );
    return id;
  };
  const sendBreakpoints = (path: string, lines: number[]) => {
    setBreakpointStatus(current => { const next = { ...current }; delete next[path]; return next; });
    const id = request("setBreakpoints", { source: { path }, breakpoints: lines.map(line => ({ line })) });
    breakpointSync.current.markSent(path, lines, id); return id;
  };
  const flushBreakpoints = () => {
    for (const [path, lines] of desiredBreakpointFiles.current) if (breakpointSync.current.changed(path, lines)) sendBreakpoints(path, lines);
    setBreakpointFailed(breakpointSync.current.hasFailures());
  };
  const start = async () => {
    if (!supported || (containerRequired && !runtimeId)) return;
    const current = generation.current.begin();
    socket.current?.close();
    socket.current = null;
    stopInFlight.current = false;
    controlRequest.current.reset();
    pausePending.current = null;
    breakpointSync.current.reset(); setBreakpointReady(false); setBreakpointFailed(false); setBreakpointStatus({});
    desiredBreakpointFiles.current = new Map([[activePath, [...breakpoints]]]);
    thread.current = undefined;
    resetInspection(); setSelectedFrame(undefined);
    setState("connecting");
    setFrames([]);
    setVariables([]);
    setLog(
      python
        ? "Starting Python inside the isolated cloud debug workspace…\n"
        : rust
          ? "Building Rust inside the isolated cloud debug workspace…\n"
          : go
            ? "Starting Delve inside the isolated cloud debug workspace…\n"
            : node
              ? "Starting js-debug inside the isolated cloud debug workspace…\n"
              : "Building a debug binary inside the isolated workspace…\n",
    );
    onStoppedLine();
    try {
      await runtimeHealth();
      if (!current()) return;
      const scheme = location.protocol === "https:" ? "wss" : "ws",
        ws = new WebSocket(
          `${scheme}://${location.host}/runtime/debug?projectId=${encodeURIComponent(projectId)}&activePath=${encodeURIComponent(activePath)}${runtimeId ? `&runtimeId=${encodeURIComponent(runtimeId)}` : ""}`,
          "ynx-code-dap-v1",
        );
      socket.current = ws;
      let cleanupAcknowledged = false;
      ws.addEventListener("message", (event) => {
        if (current() && socket.current === ws) { const envelope = JSON.parse(String(event.data)); if (envelope.type === "exit") cleanupAcknowledged = true; handle(envelope); }
      });
      ws.addEventListener("close", () => {
        if (current() && socket.current === ws) { resetInspection(); setFrames([]); setSelectedFrame(undefined); setVariables([]); onStoppedLine(); if (!cleanupAcknowledged) { setState("recovery"); setLog(value => appendDebugLog(value, "Debug connection closed before cleanup was confirmed.\n")); } }
      });
      ws.addEventListener("error", () => {
        if (!current() || socket.current !== ws) return;
        setState("recovery");
        setLog((value) => appendDebugLog(value, "Debug transport failed.\n"));
      });
    } catch (error) {
      if (!current()) return;
      setState("error");
      setLog(
        (value) =>
          appendDebugLog(value, `${error instanceof Error ? error.message : "Debug start failed."}\n`),
      );
    }
  };
  const inspectFrame = (frame: Frame) => {
    resetInspection();
    setSelectedFrame(frame.id); setVariables([]);
    onStoppedLine(frame.line, frame.source?.workspacePath);
    inspection.current.track(request("scopes", { frameId: frame.id }));
  };
  const refreshPausedState = () => {
    if (state !== "stopped" || socket.current?.readyState !== WebSocket.OPEN || stopInFlight.current) return;
    resetInspection(); setFrames([]); setSelectedFrame(undefined); setVariables([]); onStoppedLine();
    inspection.current.track(request("threads"));
  };
  const evaluate = () => {
    if (state !== "stopped" || selectedFrame === undefined || evaluationPending || !expression.trim() || expression.length > 4096 || socket.current?.readyState !== WebSocket.OPEN) return;
    setEvaluation(undefined); setEvaluationPending(true);
    inspection.current.track(request("evaluate", { expression, frameId: selectedFrame, context: "watch" }));
  };
  const requestVariables = (reference: number, root: boolean, offset = 0) => {
    const id = request("variables", variableRequestArguments(reference, pagedReferences.current.has(reference), offset));
    inspection.current.track(id); variableRequests.current.track(id, root ? null : reference, offset, root ? reference : undefined);
    if (root) scopePending.current.add(reference);
  };
  const loadMoreVariables = (reference: number) => {
    if (state !== "stopped" || !variableMore[reference] || variableRequests.current.hasPending(reference)) return;
    requestVariables(reference, false, variableChildren[reference]?.length || 0);
  };
  const loadMoreScope = (reference: number, offset: number) => {
    if (state !== "stopped" || scopePending.current.has(reference) || rootVariableCount.current >= 5000) return;
    requestVariables(reference, true, offset);
  };
  const toggleVariable = (reference: number, paged: boolean) => {
    if (!Number.isSafeInteger(reference) || reference <= 0 || state !== "stopped") return;
    const opening = !expandedVariables.has(reference);
    if (paged) pagedReferences.current.add(reference);
    setExpandedVariables(current => { const next = new Set(current); if (opening) next.add(reference); else next.delete(reference); return next; });
    if (opening && !Object.hasOwn(variableChildren, reference) && !variableRequests.current.hasPending(reference)) requestVariables(reference, false);
  };
  const checkRecovery = async () => {
    try {
      const remembered = localStorage.getItem(`ynx-code-debug:${projectId}`);
      if (remembered !== null && !/^[0-9a-f-]{36}$/.test(remembered)) throw new Error("The stored debug identity is invalid and has been retained.");
      const query = new URLSearchParams({ projectId }); if (remembered) query.set("sessionId", remembered);
      const response = await boundedReadFetch(`/runtime/debug/recovery?${query}`, { cache: "no-store" });
      if (!response.ok) throw new Error(`Recovery lookup failed (${response.status}).`);
      const result = await response.json();
      if (currentProject.current !== projectId) return;
      if (result.protocolVersion !== "ynx-code-dap-v1" || result.projectId !== projectId || !["unconfirmed", "not_recorded"].includes(result.state)) throw new Error("Invalid recovery response.");
      if (result.state === "unconfirmed" && (typeof result.sessionId !== "string" || !/^[0-9a-f-]{36}$/.test(result.sessionId))) throw new Error("Invalid original debug session identity.");
      if (result.state === "not_recorded" && result.sessionId !== null) throw new Error("Invalid recovery response.");
      if (remembered && (result.requestedSessionId !== remembered || !["cleanup_recorded", "unknown"].includes(result.receipt))) throw new Error("Invalid original-session receipt.");
      setRecoverySession(result.state === "unconfirmed" ? result.sessionId : undefined);
      const pending = result.state === "unconfirmed" ? `Original session ${result.sessionId} remains unconfirmed.` : "No active session is recorded; older session status is unknown.";
      const receipt = remembered && result.receipt === "cleanup_recorded" ? ` Service cleanup was recorded for session ${remembered}.` : "";
      setLog(value => appendDebugLog(value, `${pending}${receipt}\n`));
    } catch (error) { if (currentProject.current === projectId) setLog(value => appendDebugLog(value, `${error instanceof Error ? error.message : "Recovery lookup failed."}\n`)); }
  };
  const stopOriginal = async () => {
    const original = recoverySession;
    if (!original || recoveryBusy) return;
    setRecoveryBusy(true);
    try {
      const query = new URLSearchParams({ projectId, sessionId: original });
      const response = await fetch(`/runtime/debug/recovery/stop?${query}`, { method: "POST", credentials: "same-origin", signal: AbortSignal.timeout(15_000) });
      const value = await response.json();
      if (currentProject.current !== projectId) return;
      if (!response.ok) throw new Error(value.message || "The original session cannot be safely stopped; recovery is retained.");
      if (value.protocolVersion !== "ynx-code-dap-v1" || value.projectId !== projectId || value.sessionId !== original || value.receipt !== "cleanup_recorded") throw new Error("The original cleanup receipt is invalid; recovery is retained.");
      setRecoverySession(current => current === original ? undefined : current);
      setLog(current => appendDebugLog(current, `Service cleanup was recorded for session ${original}.\n`));
    } catch (error) { if (currentProject.current === projectId) setLog(current => appendDebugLog(current, `${error instanceof Error ? error.message : "Original stop is unconfirmed."}\n`)); }
    finally { if (currentProject.current === projectId) setRecoveryBusy(false); }
  };
  const handle = (envelope: any) => {
    if (envelope.type === "ready") {
      if (typeof envelope.sessionId === "string" && /^[0-9a-f-]{36}$/.test(envelope.sessionId)) {
        try { localStorage.setItem(`ynx-code-debug:${projectId}`, envelope.sessionId); }
        catch { setLog(value => appendDebugLog(value, "The debug identity could not be stored in this browser.\n")); }
      }
      setLog(
        (value) =>
          appendDebugLog(value, `${envelope.adapter} ready · ${envelope.sandbox.kind} · network disabled\n`),
      );
      request("initialize", {
        clientID: "ynx-code",
        clientName: "YNX Code",
        adapterID:
          envelope.language === "python"
            ? "python"
            : envelope.language === "go"
              ? "go"
              : envelope.language === "node"
                ? "node"
                : "lldb",
        linesStartAt1: true,
        columnsStartAt1: true,
        pathFormat: "path",
        supportsVariableType: true,
        supportsVariablePaging: true,
      });
      return;
    }
    if (envelope.type === "adapter-stderr") {
      if (typeof envelope.data === "string") setLog(value => appendDebugLog(value, envelope.data));
      return;
    }
    if (envelope.type === "launch-pending") {
      if (typeof envelope.message === "string") setLog(value => appendDebugLog(value, `${envelope.message}\n`));
      return;
    }
    if (envelope.type === "error") {
      setState(envelope.code === "debug_recovery_required" ? "recovery" : "error");
      setLog((value) => appendDebugLog(value, `${envelope.message}\n`));
      return;
    }
    if (envelope.type === "exit") {
      controlRequest.current.reset();
      pausePending.current = null;
      resetInspection(); setFrames([]); setSelectedFrame(undefined); setVariables([]);
      setState("ended"); onStoppedLine();
      return;
    }
    if (envelope.type !== "dap") return;
    const message: DapMessage = envelope.message;
    if (stopInFlight.current) return;
    if (message.type === "response" && message.command === "threads" && pausePending.current?.lookup !== undefined && message.request_seq === pausePending.current.lookup) {
      const id = message.body?.threads?.[0]?.id;
      if (message.success && Number.isSafeInteger(id) && id > 0) {
        thread.current = id;
        pausePending.current = { request: request("pause", { threadId: id }) };
      } else {
        pausePending.current = null; setState("running");
        setLog(value => appendDebugLog(value, `${debugResponseFailure(message) || "No running thread is available to pause."}\n`));
      }
      return;
    }
    if (message.type === "response" && message.command === "pause") {
      if (pausePending.current?.request === undefined || message.request_seq !== pausePending.current.request) return;
      if (message.success === false) {
        pausePending.current = null; setState("running");
        setLog(value => appendDebugLog(value, `${debugResponseFailure(message)}\n`));
      }
      return;
    }
    if (message.type === "response" && ["threads", "stackTrace", "scopes", "variables", "evaluate"].includes(message.command || "") && !inspection.current.accept(message.request_seq)) return;
    const failure = debugResponseFailure(message);
    if (message.type === "response" && message.command === "evaluate") {
      setEvaluationPending(false);
      setEvaluation(failure || (typeof message.body?.result === "string" ? message.body.result.slice(0, 10000) : "The adapter returned no expression result."));
      return;
    }
    if (message.type === "response" && ["continue", "next", "stepIn", "stepOut"].includes(message.command || "")) {
      const current = controlRequest.current.settle(message.request_seq);
      if (failure) {
        setLog(value => appendDebugLog(value, `${failure}\n`));
        if (current) setState("stopped");
      } else if (current && message.success) {
        resetInspection(); setFrames([]); setSelectedFrame(undefined); setVariables([]); onStoppedLine(); setState("running");
      }
      return;
    }
    if (failure) {
      if (["threads", "stackTrace", "scopes", "variables"].includes(message.command || "")) {
        if (message.command === "variables") releaseFailedVariableRequest(message.request_seq, variableRequests.current, scopePending.current);
        setInspectionFailed(true);
        setLog((value) => appendDebugLog(value, `${failure}\n`));
        return;
      }
      if (message.command === "setBreakpoints" && breakpointSync.current.failRequest(message.request_seq)) {
        setLog((value) => appendDebugLog(value, `${failure}\n`));
        flushBreakpoints();
        return;
      }
      setState("error");
      setLog((value) => appendDebugLog(value, `${failure}\n`));
      return;
    }
    if (
      message.type === "response" &&
      message.command === "initialize" &&
      message.success
    ) {
      request("launch", { args: [], stopOnEntry: (desiredBreakpointFiles.current.get(activePath) || []).length === 0 });
      return;
    }
    if (message.type === "event" && message.event === "initialized") {
      if (!breakpointSync.current.initialize()) return;
      sendBreakpoints(activePath, desiredBreakpointFiles.current.get(activePath) || []);
      flushBreakpoints();
      breakpointSync.current.markInitial();
      setBreakpointReady(true);
      return;
    }
    if (
      message.type === "response" &&
      message.command === "setBreakpoints" &&
      message.success
    ) {
      const info = breakpointSync.current.pendingInfo(message.request_seq);
      if (!info || !breakpointSync.current.finishRequest(message.request_seq)) return;
      const desired = desiredBreakpointFiles.current.get(info.path);
      if (desired && JSON.stringify(desired) === info.value) {
        const values = Array.isArray(message.body?.breakpoints) ? message.body.breakpoints.slice(0, desired.length) : [];
        setBreakpointStatus(current => ({ ...current, [info.path]: { requested: [...desired], values: values.map((value: any) => ({ id: Number.isSafeInteger(value?.id) ? value.id : undefined, verified: typeof value?.verified === "boolean" ? value.verified : undefined, line: Number.isSafeInteger(value?.line) && value.line > 0 ? value.line : undefined, message: typeof value?.message === "string" ? value.message.slice(0, 1000) : undefined })) } }));
      }
      flushBreakpoints();
      if (breakpointSync.current.claimConfiguration()) request("configurationDone");
      return;
    }
    if (message.type === "event" && message.event === "breakpoint" && message.body?.reason === "changed") {
      const value = message.body?.breakpoint;
      if (Number.isSafeInteger(value?.id)) setBreakpointStatus(current => Object.fromEntries(Object.entries(current).map(([path, status]) => [path, { ...status, values: status.values.map(item => item.id === value.id ? { ...item, verified: typeof value.verified === "boolean" ? value.verified : item.verified, line: Number.isSafeInteger(value.line) && value.line > 0 ? value.line : item.line, message: typeof value.message === "string" ? value.message.slice(0, 1000) : undefined } : item) }])));
      return;
    }
    if (
      message.type === "response" &&
      message.command === "configurationDone" &&
      message.success
    ) {
      setState(debugConfigurationComplete);
      return;
    }
    if (message.type === "event" && message.event === "stopped") {
      controlRequest.current.observeEvent();
      pausePending.current = null;
      setState("stopped");
      resetInspection(); setFrames([]); setSelectedFrame(undefined); setVariables([]);
      thread.current = message.body?.threadId;
      inspection.current.track(request("threads"));
      return;
    }
    if (message.type === "event" && message.event === "continued") {
      if (pausePending.current) return;
      controlRequest.current.observeEvent();
      resetInspection(); setFrames([]); setSelectedFrame(undefined); setVariables([]); onStoppedLine(); setState("running");
      return;
    }
    if (
      message.type === "response" &&
      message.command === "threads" &&
      message.success
    ) {
      const id = thread.current || message.body?.threads?.[0]?.id;
      if (id) {
        thread.current = id;
        inspection.current.track(request("stackTrace", { threadId: id, startFrame: 0, levels: 50 }));
      }
      return;
    }
    if (
      message.type === "response" &&
      message.command === "stackTrace" &&
      message.success
    ) {
      const next: Frame[] = message.body?.stackFrames || [];
      setFrames(next);
      if (next[0]) inspectFrame(next[0]); else onStoppedLine();
      return;
    }
    if (
      message.type === "response" &&
      message.command === "scopes" &&
      message.success
    ) {
      setVariables([]);
      for (const scope of message.body?.scopes || [])
        if (scope.variablesReference) {
          scopeNames.current.set(scope.variablesReference, typeof scope.name === "string" ? scope.name : "scope");
          if (hasVariablePagingCounts(scope)) pagedReferences.current.add(scope.variablesReference);
          requestVariables(scope.variablesReference, true);
        }
      return;
    }
    if (
      message.type === "response" &&
      message.command === "variables" &&
      message.success
    ) {
      const requestId = message.request_seq!, item = variableRequests.current.take(requestId);
      if (!item) return;
      const received: Variable[] = Array.isArray(message.body?.variables) ? message.body.variables.slice(0, 200) : [];
      if (item.reference === null) {
        const reference = item.scopeReference;
        if (reference !== undefined) scopePending.current.delete(reference);
        rootVariableCount.current += received.length;
        if (rootVariableCount.current >= 5000 || (reference !== undefined && !pagedReferences.current.has(reference) && Array.isArray(message.body?.variables) && message.body.variables.length > 200)) setRootVariablesLimited(true);
        setVariables(current => [...current, ...received].slice(0, 5000));
        if (reference !== undefined) setScopeMore(current => { const next = { ...current }; if (pagedReferences.current.has(reference) && received.length === 200 && rootVariableCount.current < 5000) next[reference] = item.offset + received.length; else delete next[reference]; return next; });
      }
      else {
        const reference = item.reference;
        setVariableChildren(current => ({ ...current, [reference]: item.offset === 0 ? received : [...(current[reference] || []), ...received] }));
        setVariableMore(current => ({ ...current, [reference]: pagedReferences.current.has(reference) && received.length === 200 }));
        setVariableLimited(current => ({ ...current, [reference]: !pagedReferences.current.has(reference) && Array.isArray(message.body?.variables) && message.body.variables.length > 200 }));
      }
      return;
    }
    if (message.type === "event" && message.event === "output")
      setLog((value) => appendDebugLog(value, typeof message.body?.output === "string" ? message.body.output : ""));
    if (
      message.type === "event" &&
      (message.event === "terminated" || message.event === "exited")
    ) {
      resetInspection(); setFrames([]); setSelectedFrame(undefined); setVariables([]);
      stopInFlight.current = true;
      controlRequest.current.reset();
      pausePending.current = null;
      setState("stopping");
      if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify({ type: "stop" }));
      onStoppedLine();
    }
  };
  const control = (command: string) => {
    if (command === "disconnect") {
      controlRequest.current.reset();
      pausePending.current = null;
      resetInspection(); setFrames([]); setSelectedFrame(undefined); setVariables([]);
      stopInFlight.current = true;
      if (socket.current?.readyState === WebSocket.OPEN) { socket.current.send(JSON.stringify({ type: "stop" })); setState("stopping"); }
      else if (!socket.current) { generation.current.invalidate(); setState("ended"); }
      else { socket.current.close(); setState("recovery"); setLog(value => appendDebugLog(value, "Debug cleanup is unconfirmed.\n")); }
      onStoppedLine();
      return;
    }
    if (command === "pause") {
      if (state !== "running" || pausePending.current || socket.current?.readyState !== WebSocket.OPEN) return;
      pausePending.current = { lookup: request("threads") };
      setState("pausing");
      return;
    }
    const threadId = thread.current;
    if (!threadId || state !== "stopped" || controlRequest.current.hasPending() || socket.current?.readyState !== WebSocket.OPEN) return;
    const id = request(command, { threadId });
    controlRequest.current.begin(id);
    setState("resuming");
  };
  return (
    <section className="debug-panel">
      <header>
        <strong>RUN AND DEBUG</strong>
        <span className={`debug-state ${state}`}>{state}</span>
      </header>
      <div className="debug-controls">
        {breakpointFailed && <button type="button" disabled={!breakpointReady || !["connecting", "running", "stopped"].includes(state) || stopInFlight.current} onClick={() => { if (socket.current?.readyState !== WebSocket.OPEN) return; breakpointSync.current.retryFailures(); flushBreakpoints(); }} title="Retry rejected breakpoint updates">Retry breakpoints</button>}
        <button type="button" onClick={() => void checkRecovery()} title="Check original debug recovery">Check recovery</button>
        {recoverySession && <button type="button" disabled={recoveryBusy} onClick={() => void stopOriginal()} title="Stop the recorded original debug session">{recoveryBusy ? "Stopping original…" : "Stop original session"}</button>}
        <button
          onClick={start}
          disabled={
            !supported ||
            (containerRequired && !runtimeId) ||
            state === "connecting" ||
            state === "running" ||
            state === "stopped" ||
            state === "resuming" ||
            state === "pausing" ||
            state === "stopping" ||
            state === "recovery" ||
            (state === "error" && socket.current !== null)
          }
          title="Start debugging"
        >
          <Play />
        </button>
        <button onClick={() => control("pause")} disabled={state !== "running"} title="Pause">
          <Pause />
        </button>
        <button
          onClick={() => control("continue")}
          disabled={state !== "stopped"}
          title="Continue"
        >
          <Play />
        </button>
        <button
          onClick={() => control("next")}
          disabled={state !== "stopped"}
          title="Step over"
        >
          <StepForward />
        </button>
        <button
          onClick={() => control("stepIn")}
          disabled={state !== "stopped"}
          title="Step into"
        >
          <Undo2 />
        </button>
        <button onClick={() => control("stepOut")} disabled={state !== "stopped"} title="Step out">
          <CornerUpLeft />
        </button>
        <button
          onClick={() => control("disconnect")}
          disabled={state === "idle" || state === "ended" || state === "stopping" || state === "recovery"}
          title="Stop"
        >
          <CircleStop />
        </button>
      </div>
      {!supported && (
        <div className="honest-boundary">
          Reviewed DAP adapters support Node.js via js-debug, Python via
          debugpy, Go via Delve and Rust/C/C++ via LLDB. Select a .js, .mjs,
          .cjs, .py, .go, .rs, .c, .cpp, .cc or .cxx file.
        </div>
      )}
      {containerRequired && !runtimeId && (
        <div className="honest-boundary">
          Select an isolated LXD cloud runtime before starting Node.js, Python,
          Go or Rust debug. Node.js uses a per-session Unix socket and Python/Go
          use container loopback internally; no adapter gets an external network
          device.
        </div>
      )}
      <DebugSection title={`BREAKPOINTS (${breakpoints.length})`}>
        {breakpoints.length ? (
          breakpoints.map((line, index) => (
            <div key={line} className="debug-row">
              <Bug /> {activePath}:{line}
              {JSON.stringify(breakpointStatus[activePath]?.requested) === breakpointKeyForLines(breakpoints) && (() => { const status = breakpointStatus[activePath]?.values[index]; return <small>{status?.verified === true ? (status.line && status.line !== line ? `Verified at line ${status.line}` : "Verified") : status?.verified === false ? `Unverified${status.message ? `: ${status.message}` : ""}` : "Unconfirmed"}</small>; })()}
            </div>
          ))
        ) : (
          <small>
            Click the editor glyph margin to add a breakpoint. With none set,
            LLDB stops on entry.
          </small>
        )}
      </DebugSection>
      <DebugSection title="CALL STACK">
        {inspectionFailed && <div><small>Some paused-state data could not be loaded. The debug session is still paused.</small><button type="button" disabled={state !== "stopped"} onClick={refreshPausedState}>Refresh paused state</button></div>}
        {frames.length ? (
          frames.map((frame) => (
            <button type="button" key={frame.id} className="debug-row" aria-pressed={selectedFrame === frame.id} disabled={state !== "stopped"} onClick={() => inspectFrame(frame)}>
              <strong>{frame.name}</strong>
              <span>
                {frame.source?.name || frame.source?.path?.split("/").pop()}:
                {frame.line}
              </span>
            </button>
          ))
        ) : (
          <small>No paused stack.</small>
        )}
      </DebugSection>
      <DebugSection title="VARIABLES">
        {rootVariablesLimited && <small>Only the first variables from one or more scopes are shown.</small>}
        {variables.length ? (
          <DebugVariables variables={variables} childrenByReference={variableChildren} more={variableMore} limited={variableLimited} expanded={expandedVariables} toggle={toggleVariable} loadMore={loadMoreVariables} />
        ) : (
          <small>No paused variables.</small>
        )}
        {rootVariableCount.current < 5000 && Object.entries(scopeMore).map(([reference, offset]) => <button type="button" key={reference} onClick={() => loadMoreScope(Number(reference), offset)}>Load more {scopeNames.current.get(Number(reference)) || "scope"}</button>)}
      </DebugSection>
      <DebugSection title="EVALUATE">
        <form onSubmit={event => { event.preventDefault(); evaluate(); }}>
          <label>Expression <input value={expression} maxLength={4096} onChange={event => setExpression(event.target.value)} disabled={state !== "stopped"} /></label>
          <button type="submit" disabled={state !== "stopped" || selectedFrame === undefined || evaluationPending || !expression.trim()}>{evaluationPending ? "Evaluating…" : "Evaluate"}</button>
        </form>
        <small>Expressions run in the selected frame and may change program state.</small>
        {evaluation !== undefined && <pre>{evaluation}</pre>}
      </DebugSection>
      {log && <pre className="debug-log">{log}</pre>}
    </section>
  );
}
function breakpointKeyForLines(lines: number[]) { return JSON.stringify(lines); }
function DebugVariables({ variables, childrenByReference, more, limited, expanded, toggle, loadMore, depth = 0 }: { variables: Variable[]; childrenByReference: Record<number, Variable[]>; more: Record<number, boolean>; limited: Record<number, boolean>; expanded: Set<number>; toggle: (reference: number, paged: boolean) => void; loadMore: (reference: number) => void; depth?: number }) {
  return <>{variables.map((variable, index) => {
    const reference = variable.variablesReference, canExpand = Number.isSafeInteger(reference) && reference > 0 && depth < 8, open = canExpand && expanded.has(reference);
    return <div key={`${variable.name}:${index}`}>
      <div className="debug-variable" style={{ paddingLeft: `${depth * 12}px` }}>
        {canExpand && <button type="button" aria-expanded={open} aria-label={`${open ? "Collapse" : "Expand"} ${variable.name}`} onClick={() => toggle(reference, hasVariablePagingCounts(variable))}>{open ? "▾" : "▸"}</button>}
        <strong>{variable.name}</strong><span>{variable.value}</span><em>{variable.type}</em>
      </div>
      {open && (Object.hasOwn(childrenByReference, reference) ? <><DebugVariables variables={childrenByReference[reference]} childrenByReference={childrenByReference} more={more} limited={limited} expanded={expanded} toggle={toggle} loadMore={loadMore} depth={depth + 1} />{more[reference] && <button type="button" onClick={() => loadMore(reference)}>Load more {variable.name}</button>}{limited[reference] && <small>Only the first 200 entries are shown; paging counts were not provided.</small>}</> : <small>Loading…</small>)}
    </div>;
  })}</>;
}
function DebugSection({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <details open className="debug-section">
      <summary>{title}</summary>
      <div>{children}</div>
    </details>
  );
}
