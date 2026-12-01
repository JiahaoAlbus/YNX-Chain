import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { runtimeHealth, stopTerminalSession, loadWorkspace } from "../runtime/client";
import { assertTerminalIdentity, createTerminalSyncTracker, forgetSynchronizedTerminal, recordTerminalSyncEvent, stopAndSynchronizeTerminal } from "./admission";
import { assertTerminalInputHandoff, createTerminalChannel, createTerminalConnectionState, suspendTerminalInput } from "./channel";
import { createInputReceiptStore, recordTerminalInputSeal } from "./input-receipts";
import { updateTaskOutput } from "./task-output";
import { registerOriginalTerminalStop } from "./stop-registry";

export function TerminalPanel({ output, running }:{output:string;running:boolean}){
  const host=useRef<HTMLDivElement>(null),terminal=useRef<Terminal|null>(null),last=useRef("");
  useEffect(()=>{if(!host.current)return;const instance=new Terminal({convertEol:true,fontFamily:"'SFMono-Regular',Consolas,'Liberation Mono',monospace",fontSize:12,lineHeight:1.35,theme:{background:"#101114",foreground:"#d6d9df",cursor:"#5f8cff",selectionBackground:"#315db480"},disableStdin:true,scrollback:3000});const fit=new FitAddon();instance.loadAddon(fit);instance.open(host.current);fit.fit();terminal.current=instance;const observer=new ResizeObserver(()=>fit.fit());observer.observe(host.current);return()=>{observer.disconnect();instance.dispose();terminal.current=null;last.current=""}},[]);
  useEffect(()=>{const instance=terminal.current;if(instance)last.current=updateTaskOutput(instance,last.current,output)},[output]);
  return <div className="relative h-full min-h-0 w-full bg-[#101114]"><div ref={host} className="h-full min-h-0 w-full p-2" aria-label="Task terminal output" />{running && <span className="absolute right-3 top-2 rounded bg-[#20242b] px-2 py-1 text-[11px] text-[#91afff]" role="status">Task running…</span>}</div>;
}

export function InteractiveTerminal({ projectId, runtimeId, requiredOriginalSession, onWorkspaceSync, onActive, onVerifiedStopped, completedSession }: { projectId: string; runtimeId?: string; requiredOriginalSession?: string; onWorkspaceSync: (revision: number) => void | Promise<void>; onActive: (active: boolean) => void; onVerifiedStopped: (sessionId: string, runtimeId?: string) => void; completedSession: { current: Set<string> } }) {
  const host = useRef<HTMLDivElement>(null), terminal = useRef<Terminal | null>(null), socket = useRef<WebSocket | null>(null);
  const liveChannel = useRef<ReturnType<typeof createTerminalChannel> | null>(null);
  const connectionState = useRef(createTerminalConnectionState());
  const reattachInFlight = useRef(false);
  const connectedIdentity = useRef<string | undefined>(undefined);
  const [generation, setGeneration] = useState(0), [connection, setConnection] = useState<"connecting" | "connected" | "detached" | "stopping" | "stopped" | "recovery">("connecting");
  const storageKey = `ynx-code-terminal:${projectId}:${runtimeId || "local"}`;
  useEffect(() => {
    if (!host.current) return;
    const state = createTerminalConnectionState(); connectionState.current = state;
    reattachInFlight.current = false;
    connectedIdentity.current = undefined;
    onActive(true);
    const instance = new Terminal({ convertEol: false, fontFamily: "'SFMono-Regular',Consolas,'Liberation Mono',monospace", fontSize: 12, lineHeight: 1.35, theme: { background: "#101114", foreground: "#d6d9df", cursor: "#5f8cff", selectionBackground: "#315db480" }, scrollback: 5000, cursorBlink: true, disableStdin: true });
    const fit = new FitAddon(); instance.loadAddon(fit); instance.open(host.current); fit.fit(); terminal.current = instance;
    setConnection("connecting"); instance.writeln("YNX Code workspace terminal · connecting…");
    let disposed = false, exited = false, ws: WebSocket | undefined, sessionId: string | undefined, channel: ReturnType<typeof createTerminalChannel> | undefined, unregisterStop: (() => void) | undefined;
    const synchronization = createTerminalSyncTracker(onWorkspaceSync);
    const connect = async () => {
      try {
        await runtimeHealth(); if (disposed) return;
        const scheme = location.protocol === "https:" ? "wss" : "ws", resumeId = localStorage.getItem(storageKey);
        if (requiredOriginalSession && resumeId !== requiredOriginalSession) throw new Error("The original terminal identity changed; recovery is retained.");
        sessionId = resumeId || undefined;
        const handoffKey = resumeId ? `${storageKey}:handoff:${resumeId}` : undefined;
        const handoff = handoffKey ? sessionStorage.getItem(handoffKey) : null;
        if (handoff !== null && !/^[0-9a-f-]{36}$/.test(handoff)) throw new Error("The original terminal handoff is invalid and retained.");
        const query = new URLSearchParams({ projectId }); if (runtimeId) query.set("runtimeId", runtimeId); if (resumeId) query.set("sessionId", resumeId); if (handoff) query.set("handoff", handoff);
        ws = new WebSocket(`${scheme}://${location.host}/runtime/terminals?${query}`, "ynx-code-terminal-v1"); socket.current = ws;
        channel = createTerminalChannel(ws);
        liveChannel.current = channel;
        ws.addEventListener("open", () => { fit.fit(); });
        ws.addEventListener("message", event => {
          if (disposed) return;
          const value = JSON.parse(String(event.data));
          if (value.type === "output" || value.type === "replay") { if (value.type === "replay" && value.truncated === true) instance.writeln("\r\nEarlier terminal output is no longer available in this replay.\r\n"); instance.write(value.data); }
          else if (value.type === "ready") {
            if (exited || reattachInFlight.current || !state.canAdmitInput()) { suspendTerminalInput(channel, instance); return; }
            if (typeof value.sessionId !== "string" || !/^[0-9a-f-]{36}$/.test(value.sessionId) || (resumeId && value.sessionId !== resumeId) || (requiredOriginalSession && value.sessionId !== requiredOriginalSession)) { synchronization.conflict(); setConnection(state.requireRecovery()); instance.writeln("Terminal session identity is invalid; recovery is retained."); return; }
            sessionId = value.sessionId;
            connectedIdentity.current = value.sessionId;
            try {
              assertTerminalIdentity(localStorage, storageKey, resumeId);
              localStorage.setItem(storageKey, value.sessionId);
              const receiptKey = `${storageKey}:input:${value.sessionId}`;
              const receiptPresent = sessionStorage.getItem(receiptKey) !== null;
              if (handoff && value.historyContinued !== true) throw new Error("The original terminal handoff was not confirmed.");
              // Only a one-time server-verified transfer can continue this tab's prior receipt history.
              const priorHistoryUnconfirmed = Boolean(resumeId) && !(handoff && value.historyContinued === true && receiptPresent);
              const receipts = createInputReceiptStore(sessionStorage, receiptKey, value.sessionId);
              const initialReceipts = receipts.read();
              receipts.write(priorHistoryUnconfirmed ? { ...initialReceipts, legacyUnknown: true } : initialReceipts, initialReceipts);
              if (handoffKey && handoff) { if (sessionStorage.getItem(handoffKey) !== handoff) throw new Error("The original terminal handoff changed."); sessionStorage.removeItem(handoffKey); }
              if (value.inputSealed === true) { suspendTerminalInput(channel, instance); setConnection(state.requireRecovery()); instance.writeln("Terminal input was sealed by the original connection. Recovery is retained."); return; }
              const pending = channel?.admit(value.inputReceipts === true, receipts, value.inputSealSupported === true, value.reattachHandoffSupported === true) || 0;
              if (pending) instance.writeln("\r\nPrevious input has no handoff receipt. Inspect the session before entering it again.");
              const original = value.sessionId as string;
              unregisterStop?.();
              unregisterStop = registerOriginalTerminalStop(projectId, { sessionId: original, runtimeId }, async () => {
                if (disposed || !channel?.supportsSeal() || connectedIdentity.current !== original || liveChannel.current !== channel) throw new Error("The original terminal connection cannot seal input; recovery is retained.");
                if (!state.beginStop()) throw new Error("The original terminal stop is already in progress.");
                instance.options.disableStdin = true; setConnection("stopping");
                try {
                  const seal = await channel.seal(original);
                  if (disposed || liveChannel.current !== channel) throw new Error("The original terminal connection changed; recovery is retained.");
                  assertTerminalIdentity(localStorage, storageKey, original);
                  recordTerminalInputSeal(sessionStorage, storageKey, original, seal);
                  assertTerminalInputHandoff(channel);
                } catch (error) { if (!disposed) { setConnection(state.stopFailed()); instance.writeln(error instanceof Error ? error.message : "Terminal input seal is unconfirmed."); } throw error; }
              });
              instance.options.disableStdin = false; fit.fit(); channel?.resize(instance.cols, instance.rows); setConnection("connected"); instance.writeln(`ready · ${value.sandbox.kind}`);
            } catch { channel?.detach(); instance.options.disableStdin = true; setConnection(state.requireRecovery()); instance.writeln("Terminal input recovery is unavailable. The original session remains open; inspect it before retrying."); }
          }
          else if (value.type === "input-accepted" && Number.isSafeInteger(value.inputId)) {
            try { channel?.accepted(value.inputId); } catch { channel?.detach(); instance.options.disableStdin = true; setConnection(state.requireRecovery()); instance.writeln("Terminal input receipt could not be retained. Inspect the original session before retrying."); }
          }
          else if (value.type === "input-sealed") { if (!channel?.sealed(value.sessionId, value.inputSeal)) { suspendTerminalInput(channel, instance); setConnection(state.requireRecovery()); instance.writeln("Terminal input seal could not be verified."); } }
          else if (value.type === "reattach-prepared") { if (!channel?.reattachPrepared(value.sessionId, value.handoff)) { suspendTerminalInput(channel, instance); setConnection(state.requireRecovery()); instance.writeln("Terminal reattachment could not be verified."); } }
          else if (value.type === "workspace-synced") recordTerminalSyncEvent(synchronization, value);
          else if (value.type === "workspace-sync-conflict") { suspendTerminalInput(channel, instance); recordTerminalSyncEvent(synchronization, value); setConnection(state.requireRecovery()); instance.writeln(`\r\nWorkspace cleanup ${value.stage || "failed"}: ${value.code} · ${value.message}`); }
          else if (value.type === "exit") { suspendTerminalInput(channel, instance); exited = true; void synchronization.finish().then(() => { if (disposed || !state.canCompleteFromExit()) return; if (!sessionId) throw new Error("Terminal session identity is missing; recovery is retained."); assertTerminalInputHandoff(channel); forgetSynchronizedTerminal(localStorage, storageKey, sessionId, completedSession); onVerifiedStopped(sessionId, runtimeId); setConnection(state.completed()); onActive(false); instance.writeln("\r\nTerminal stopped; workspace synchronization reviewed."); }).catch(error => { if (!disposed) { setConnection(state.requireRecovery()); instance.writeln(String(error)); } }); }
          else if (value.type === "error") { suspendTerminalInput(channel, instance); setConnection(state.requireRecovery()); instance.writeln(value.message); }
        });
        ws.addEventListener("close", event => { unregisterStop?.(); unregisterStop = undefined; const pending = channel?.detach() || 0; if (socket.current === ws) socket.current = null; if (disposed) return; instance.options.disableStdin = true; if (pending) instance.writeln("\r\nSome input has no handoff receipt. Inspect the session before entering it again."); if (exited) return; const next = state.closed(); setConnection(next); if (next === "detached" || next === "recovery") instance.writeln(`\r\nTerminal detached (${event.code}). Use Stop to verify and synchronize this session, or Reconnect.`); });
      } catch (error) { if (!disposed) { setConnection("detached"); instance.writeln(error instanceof Error ? error.message : "Terminal connection failed."); } }
    };
    void connect();
    const input = instance.onData(data => {
      try { if (channel?.input(data)) return; } catch { /* Delivery may have stopped after a prefix. */ }
      instance.options.disableStdin = true;
      setConnection(state.requireRecovery());
      instance.writeln("\r\nTerminal input delivery is unconfirmed. Reconnect and inspect the session before entering it again.");
    });
    const observer = new ResizeObserver(() => { fit.fit(); channel?.resize(instance.cols, instance.rows); }); observer.observe(host.current);
    return () => { disposed = true; unregisterStop?.(); channel?.detach(); if (liveChannel.current === channel) liveChannel.current = null; observer.disconnect(); input.dispose(); ws?.close(); instance.dispose(); terminal.current = null; if (socket.current === ws) socket.current = null; };
  // The required original identity is captured for this connection. Clearing
  // it after verified Stop must not itself dispatch a new terminal.
  }, [projectId, runtimeId, generation, onWorkspaceSync, onActive, onVerifiedStopped, storageKey]);
  const stop = async () => {
    const state = connectionState.current;
    const transition = state.beginStop(); if (!transition) return;
    if (terminal.current) terminal.current.options.disableStdin = true;
    const id = connectedIdentity.current;
    if (!id) { setConnection(state.stopFailed()); terminal.current?.writeln("No admitted session identity. Retry workspace admission or use Remote Explorer."); return; }
    try { assertTerminalIdentity(localStorage, storageKey, id); }
    catch { setConnection(state.stopFailed()); terminal.current?.writeln("Terminal session identity changed or is unavailable. Recovery is retained."); return; }
    setConnection(transition);
    try {
      const channel = liveChannel.current;
      const seal = channel?.supportsSeal() ? await channel.seal(id) : undefined;
      if (connectionState.current !== state || liveChannel.current !== channel) throw new Error("The terminal connection changed; original recovery is retained.");
      assertTerminalIdentity(localStorage, storageKey, id);
      if (seal) recordTerminalInputSeal(sessionStorage, storageKey, id, seal);
      if (!seal) suspendTerminalInput(channel, terminal.current);
      await stopAndSynchronizeTerminal(id, async original => {
        const receipt = await stopTerminalSession(original);
        if (seal && (!receipt || typeof receipt !== "object" || receipt.inputSeal !== seal)) throw new Error("The original terminal input seal is unconfirmed.");
        return receipt;
      }, () => loadWorkspace(projectId), onWorkspaceSync, original => { if (!seal) throw new Error("The original terminal input seal is unavailable; recovery is retained."); if (connectionState.current !== state || liveChannel.current !== channel) throw new Error("The terminal connection changed; original recovery is retained."); assertTerminalInputHandoff(channel); forgetSynchronizedTerminal(localStorage, storageKey, original, completedSession); onVerifiedStopped(original, runtimeId); });
      if (connectionState.current !== state) return;
      setConnection(state.completed()); onActive(false);
      terminal.current?.writeln("\r\nTerminal stopped and synchronized.");
    } catch (error) { if (connectionState.current !== state) return; setConnection(state.stopFailed()); terminal.current?.writeln(error instanceof Error ? error.message : "Stop failed; recovery remains protected."); }
  };
  const reconnect = async () => {
    if (connection === "stopped") { try { assertTerminalIdentity(localStorage, storageKey, null); } catch { setConnection(connectionState.current.requireRecovery()); terminal.current?.writeln("Another terminal identity is present or unavailable; recovery is retained."); return; } }
    if (connection === "connected" || liveChannel.current?.canRetryReattach()) {
      const channel = liveChannel.current, id = connectedIdentity.current;
      if (!channel || !id || reattachInFlight.current) return;
      if (!channel.supportsHandoff()) { terminal.current?.writeln("This service cannot verify reattachment; prior input history will remain unconfirmed."); setGeneration(value => value + 1); return; }
      if (!channel.canPrepareReattach()) { terminal.current?.writeln("Terminal input must be confirmed and handoff supported before reconnecting."); return; }
      reattachInFlight.current = true; if (terminal.current) terminal.current.options.disableStdin = true; setConnection("connecting");
      try {
        const handoff = await channel.prepareReattach(id);
        if (liveChannel.current !== channel) throw new Error("The original terminal connection changed.");
        assertTerminalIdentity(localStorage, storageKey, id);
        const key = `${storageKey}:handoff:${id}`, prior = sessionStorage.getItem(key);
        if (prior !== null && prior !== handoff) throw new Error("A different original terminal handoff is retained.");
        sessionStorage.setItem(key, handoff);
        if (sessionStorage.getItem(key) !== handoff) throw new Error("The original terminal handoff could not be retained.");
      } catch (error) { reattachInFlight.current = false; if (!channel.canRetryReattach()) suspendTerminalInput(channel, terminal.current); setConnection(connectionState.current.requireRecovery()); terminal.current?.writeln(error instanceof Error ? error.message : "Terminal reattachment is unconfirmed."); return; }
    }
    setGeneration(value => value + 1);
  };
  return <div className="relative h-full min-h-0 w-full bg-[#101114]"><div className="absolute right-3 top-2 z-10 flex gap-1"><button className="rounded border border-white/20 bg-[#20242b] px-2 py-1 text-[11px] text-white" disabled={connection === "connecting" || connection === "stopping"} onClick={() => void reconnect()}>{connection === "stopped" ? "New terminal" : "Reconnect"}</button><button className="rounded border border-white/20 bg-[#20242b] px-2 py-1 text-[11px] text-white disabled:opacity-40" disabled={connection === "connecting" || connection === "stopped" || connection === "stopping"} onClick={() => void stop()}>{connection === "stopping" ? "Stopping…" : connection === "recovery" ? "Retry Stop" : "Stop"}</button></div><div ref={host} className="h-full min-h-0 w-full p-2" aria-label="Interactive isolated workspace terminal" /></div>;
}
