import { useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import { applyLocalCollaborationFiles, readCollaborationFiles as readFiles } from "./document";
import { createCollaborationUpdateLedger, inspectCollaborationCheckpoint, inspectCollaborationUpdates, type CollaborationCheckpointReceipt, type CollaborationUpdateReceipt } from "./update-ledger";
import { acknowledgeCollaborationUpdate, parseCollaborationUpdateIntents, prepareCollaborationUpdate } from "./update-intent";
import { acknowledgeCollaborationCheckpoint, parseCheckpointPreparations, prepareCollaborationCheckpoint } from "./checkpoint-recovery";
import { Button } from "../components/ui/button";
import {
  createCollaborationInvite,
  createCollaborationRoom,
  collaborationAccess,
  lookupCollaborationCheckpoint,
  lookupCollaborationUpdate,
  listCollaborationUpdateIntents,
  listCollaborationCheckpointPreparations,
  recoverCollaborationCheckpoint,
  redeemCollaborationInvite,
  revokeCollaborationMember,
  runtimeHealth,
  type CollaborationRole,
  type CollaborationMember,
} from "../runtime/client";

type Participant = { clientId: string; role: CollaborationRole; name?: string };
type Chat = {
  clientId: string;
  role: CollaborationRole;
  text: string;
  sentAt: string;
};
type Cursor = { path: string; anchor: number; head: number };
type Props = {
  projectId: string;
  files: Record<string, string>;
  cursor: Cursor;
  onRemoteFiles: (files: Record<string, string>, base: Record<string, string> | null) => boolean;
  onCheckpoint: (revision: number) => void;
  onAccessChange: (role: CollaborationRole | undefined) => void;
  onSessionChange: (active: boolean) => void;
  onLeave: () => Promise<void>;
};
const WRITERS = new Set<CollaborationRole>(["owner", "editor"]);

export function CollaborationPanel({
  projectId,
  files,
  cursor,
  onRemoteFiles,
  onCheckpoint,
  onAccessChange,
  onSessionChange,
  onLeave,
}: Props) {
  const [roomId, setRoomId] = useState(
      () => localStorage.getItem(`ynx-code-room:${projectId}`) || "",
    ),
    [role, setRole] = useState<CollaborationRole>(),
    [status, setStatus] = useState(roomId ? "reconnecting" : "not shared"),
    [inviteRole, setInviteRole] =
      useState<Exclude<CollaborationRole, "owner">>("editor"),
    [invite, setInvite] = useState<{ token: string; expiresAt: string }>(),
    [joinToken, setJoinToken] = useState(""),
    [participants, setParticipants] = useState<Participant[]>([]),
    [members, setMembers] = useState<CollaborationMember[]>([]),
    [chat, setChat] = useState<Chat[]>([]),
    [message, setMessage] = useState(""),
    [error, setError] = useState(""),
    [conflictFiles, setConflictFiles] = useState<Record<string, string> | null>(null),
    [sharingUnconfirmed, setSharingUnconfirmed] = useState(false),
    [pendingUpdates, setPendingUpdates] = useState(0),
    [checkpointPending, setCheckpointPending] = useState(false),
    [receiptResults, setReceiptResults] = useState<CollaborationUpdateReceipt[]>([]),
    [checkpointReceipt, setCheckpointReceipt] = useState<CollaborationCheckpointReceipt>(),
    [checkpointRecoveryUnconfirmed, setCheckpointRecoveryUnconfirmed] = useState(false),
    [receiptBusy, setReceiptBusy] = useState(false),
    [syncEpoch, setSyncEpoch] = useState(0),
    [reconnectTick, setReconnectTick] = useState(0);
  const socket = useRef<WebSocket | null>(null),
    document = useRef<Y.Doc | null>(null),
    connected = useRef(false),
    restarting = useRef(false),
    conflict = useRef(false),
    updateLedger = useRef(createCollaborationUpdateLedger()),
    resumeProof = useRef<{ updates: CollaborationUpdateReceipt[]; checkpoint?: CollaborationCheckpointReceipt } | null>(null),
    checkpointRecoveryStarted = useRef(false),
    resumeAcknowledgementStarted = useRef(false),
    acknowledgedIntents = useRef(new Set<string>()),
    acknowledgedCheckpoints = useRef(new Set<string>()),
    clientId = useRef<string | null>(null),
    remoteCallback = useRef(onRemoteFiles),
    checkpointCallback = useRef(onCheckpoint),
    accessCallback = useRef(onAccessChange),
    sessionCallback = useRef(onSessionChange),
    cursorRef = useRef(cursor);
  const roomIdRef = useRef(roomId); roomIdRef.current = roomId;
  remoteCallback.current = onRemoteFiles;
  checkpointCallback.current = onCheckpoint;
  accessCallback.current = onAccessChange;
  sessionCallback.current = onSessionChange;
  cursorRef.current = cursor;
  const pauseSharing = () => { updateLedger.current.pause(); setSharingUnconfirmed(true); setStatus("sharing unconfirmed"); };
  const finishVerifiedResume = (): boolean => {
    const proof = resumeProof.current;
    if (!proof) return true;
    if (!updateLedger.current.resumeVerified(proof.updates, proof.checkpoint)) { resumeProof.current = null; pauseSharing(); return false; }
    resumeProof.current = null; setPendingUpdates(0); setCheckpointPending(false); setReceiptResults([]); setCheckpointReceipt(undefined);
    setCheckpointRecoveryUnconfirmed(false); checkpointRecoveryStarted.current = false; setSharingUnconfirmed(false);
    return true;
  };

  useEffect(() => {
    if (roomId) localStorage.setItem(`ynx-code-room:${projectId}`, roomId);
    else localStorage.removeItem(`ynx-code-room:${projectId}`);
  }, [projectId, roomId]);
  useEffect(() => {
    sessionCallback.current(Boolean(roomId));
    if (!roomId) {
      setStatus("not shared");
      setRole(undefined);
      setParticipants([]);
      setMembers([]);
      connected.current = false;
      accessCallback.current(undefined);
      return;
    }
    let disposed = false,
      retry: ReturnType<typeof setTimeout> | undefined;
    let dispatchQueue = Promise.resolve();
    restarting.current = false;
    const doc = new Y.Doc();
    document.current = doc;
    const publish = (update: Uint8Array, origin: unknown) => {
      if (origin !== "local-ui") return;
      try {
        const operationId = crypto.randomUUID();
        if (!updateLedger.current.stage(update, operationId)) { pauseSharing(); return; }
        setPendingUpdates(updateLedger.current.pendingCount());
        const originalSocket = socket.current, originalUpdate = update.slice();
        if (originalSocket?.readyState !== WebSocket.OPEN) { pauseSharing(); return; }
        dispatchQueue = dispatchQueue.then(async () => {
          if (disposed || updateLedger.current.isPaused() || socket.current !== originalSocket || originalSocket.readyState !== WebSocket.OPEN) { if (!disposed) pauseSharing(); return; }
          const hash = await crypto.subtle.digest("SHA-256", Uint8Array.from(originalUpdate));
          const updateSha256 = Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, "0")).join("");
          if (disposed || updateLedger.current.isPaused() || socket.current !== originalSocket || originalSocket.readyState !== WebSocket.OPEN) { if (!disposed) pauseSharing(); return; }
          await prepareCollaborationUpdate(roomId, operationId, updateSha256);
          if (disposed || updateLedger.current.isPaused() || socket.current !== originalSocket || originalSocket.readyState !== WebSocket.OPEN) { if (!disposed) pauseSharing(); return; }
          originalSocket.send(JSON.stringify({ type: "update", operationId, update: toBase64(originalUpdate) }));
        }).catch(() => { if (!disposed) pauseSharing(); });
      }
      catch { pauseSharing(); }
    };
    doc.on("update", publish);
    (async () => {
      try {
        await runtimeHealth();
        const access = await collaborationAccess(roomId);
        if (disposed) return;
        setRole(access.role);
        setMembers(access.members || []);
        const originalIntents = parseCollaborationUpdateIntents(await listCollaborationUpdateIntents(roomId));
        const originalCheckpoints = parseCheckpointPreparations(await listCollaborationCheckpointPreparations(roomId));
        if (disposed) return;
        if (!originalIntents || !originalCheckpoints) { pauseSharing(); setError("Original collaboration operations could not be listed safely."); return; }
        if (originalIntents.length || originalCheckpoints.length) {
          if (!updateLedger.current.isPaused()) {
            if (originalIntents.length) updateLedger.current.restoreIntents(originalIntents);
            if (originalCheckpoints.length) updateLedger.current.restoreCheckpoint(originalCheckpoints[0]);
          } else {
            const known = new Set(updateLedger.current.snapshot().map(entry => entry.id));
            if (originalIntents.some(entry => !known.has(entry.id)) || originalCheckpoints.some(id => id !== updateLedger.current.checkpointId())) updateLedger.current.invalidate();
          }
          setPendingUpdates(updateLedger.current.pendingCount()); setCheckpointPending(updateLedger.current.hasCheckpoint()); pauseSharing();
          setError("Original collaboration operations need confirmation before reconnecting."); return;
        }
        const scheme = location.protocol === "https:" ? "wss" : "ws",
          ws = new WebSocket(
            `${scheme}://${location.host}/runtime/collaboration?roomId=${encodeURIComponent(roomId)}`,
            "ynx-code-collaboration-v1",
          );
        socket.current = ws;
        ws.addEventListener("message", (event) => {
          if (disposed || restarting.current) return;
          const value = JSON.parse(String(event.data));
          if (value.type === "ready") {
            if (updateLedger.current.isPaused() && !resumeProof.current) { pauseSharing(); return; }
            clientId.current = value.clientId;
            try { Y.applyUpdate(doc, fromBase64(value.update), "remote"); }
            catch { resumeProof.current = null; pauseSharing(); return; }
            setRole(value.role);
            accessCallback.current(value.role);
            setParticipants(
              value.participants || [
                { clientId: value.clientId, role: value.role },
              ],
            );
            setStatus(updateLedger.current.isPaused() ? "sharing unconfirmed" : "connected");
            setError("");
            connected.current = true;
            const remoteFiles = readFiles(doc);
            const wasConflicted = conflict.current; conflict.current = true;
            if (wasConflicted || !remoteCallback.current(remoteFiles, null)) {
              conflict.current = true; setConflictFiles(remoteFiles);
            } else if (finishVerifiedResume()) { conflict.current = false; setStatus("connected"); setSyncEpoch(value => value + 1); }
            else { conflict.current = true; setConflictFiles(remoteFiles); }
            if (cursorRef.current.path)
              ws.send(
                JSON.stringify({
                  type: "presence",
                  ...cursorRef.current,
                  name: "YNX collaborator",
                }),
              );
          } else if (value.type === "access-revoked") {
            setError("Your collaboration access was revoked.");
            if (updateLedger.current.pendingCount() || updateLedger.current.hasCheckpoint() || updateLedger.current.isPaused()) pauseSharing(); else setRoomId("");
          } else if (value.type === "update") {
            const base = readFiles(doc);
            Y.applyUpdate(doc, fromBase64(value.update), "remote");
            const remoteFiles = readFiles(doc);
            const wasConflicted = conflict.current; conflict.current = true;
            if (wasConflicted || !remoteCallback.current(remoteFiles, base)) {
              conflict.current = true; setConflictFiles(remoteFiles);
            } else { conflict.current = false; setSyncEpoch(value => value + 1); }
          } else if (value.type === "presence") {
            setParticipants((current) =>
              value.action === "leave"
                ? current.filter((item) => item.clientId !== value.clientId)
                : upsert(current, {
                    clientId: value.clientId,
                    role: value.role || "viewer",
                    name: value.name,
                  }),
            );
            if (value.action === "join" && access.role === "owner")
              collaborationAccess(roomId)
                .then((next) => setMembers(next.members || []))
                .catch(() => {});
          } else if (value.type === "chat")
            setChat((current) => [...current, value].slice(-100));
          else if (value.type === "ack" && value.operation === "update") {
            if (!updateLedger.current.acknowledge(value.operationId)) pauseSharing();
            else if (socket.current?.readyState === WebSocket.OPEN) try { socket.current.send(JSON.stringify({ type: "ack-receipt", operationId: value.operationId })); } catch { /* The server retains an unresolved intent. */ }
            setPendingUpdates(updateLedger.current.pendingCount());
          } else if (value.type === "checkpoint") {
            if (!updateLedger.current.isPaused()) {
              if (value.clientId === clientId.current && updateLedger.current.hasCheckpoint()) {
                if (!updateLedger.current.acknowledgeCheckpoint(value.operationId)) pauseSharing();
                else if (socket.current?.readyState === WebSocket.OPEN) try { socket.current.send(JSON.stringify({ type: "checkpoint-receipt", operationId: value.operationId })); } catch { /* The server retains an unresolved preparation. */ }
                setCheckpointPending(updateLedger.current.hasCheckpoint());
              }
              if (!updateLedger.current.isPaused()) { checkpointCallback.current(value.revision); setStatus(`checkpoint r${value.revision}`); }
            }
          } else if (value.type === "error") {
            if (value.code === "collaboration_storage_unconfirmed" || updateLedger.current.pendingCount() || updateLedger.current.hasCheckpoint()) pauseSharing();
            setError(value.message || "Collaboration operation failed.");
          }
        });
        ws.addEventListener("close", (event) => {
          if (disposed || restarting.current) return;
          connected.current = false;
          if (updateLedger.current.pendingCount() || updateLedger.current.hasCheckpoint() || updateLedger.current.isPaused()) { resumeProof.current = null; pauseSharing(); return; }
          if (event.code === 4003) {
            setError("Your collaboration access was revoked.");
            setRoomId("");
            return;
          }
          setStatus("reconnecting");
          retry = setTimeout(
            () => setReconnectTick((value) => value + 1),
            1500,
          );
        });
        ws.addEventListener("error", () =>
          setError("Collaboration connection failed."),
        );
      } catch (value) {
        if (!disposed) {
          if (updateLedger.current.isPaused()) { resumeProof.current = null; pauseSharing(); return; }
          const denied =
            typeof value === "object" &&
            value !== null &&
            "code" in value &&
            (value as { code?: string }).code === "collaboration_forbidden";
          setError(
            denied
              ? "Your collaboration access is no longer active."
              : value instanceof Error
                ? value.message
                : "Collaboration connection failed.",
          );
          if (denied) setRoomId("");
          else {
            setStatus("reconnecting");
            retry = setTimeout(
              () => setReconnectTick((value) => value + 1),
              1500,
            );
          }
        }
      }
    })();
    return () => {
      disposed = true;
      if (retry) clearTimeout(retry);
      doc.off("update", publish);
      doc.destroy();
      document.current = null;
      socket.current?.close();
      socket.current = null;
      connected.current = false;
    };
  }, [roomId, reconnectTick]);
  useEffect(() => {
    const doc = document.current;
    if (!doc || !connected.current || conflict.current || updateLedger.current.isPaused() || !role || !WRITERS.has(role)) return;
    applyLocalCollaborationFiles(doc, files);
  }, [files, role, syncEpoch]);
  useEffect(() => {
    if (socket.current?.readyState === WebSocket.OPEN && cursor.path)
      socket.current.send(
        JSON.stringify({
          type: "presence",
          ...cursor,
          name: "YNX collaborator",
        }),
      );
  }, [cursor, roomId]);

  const create = async () => {
      try {
        setError("");
        const value = await createCollaborationRoom(projectId);
        setRoomId(value.roomId);
        setRole(value.role);
      } catch (value) {
        setError(
          value instanceof Error ? value.message : "Room creation failed.",
        );
      }
    },
    join = async () => {
      try {
        setError("");
        const value = await redeemCollaborationInvite(joinToken.trim());
        setJoinToken("");
        setRoomId(value.roomId);
        setRole(value.role);
      } catch (value) {
        setError(
          value instanceof Error
            ? value.message
            : "Invitation could not be redeemed.",
        );
      }
    },
    makeInvite = async () => {
      if (!roomId) return;
      try {
        setError("");
        setInvite(await createCollaborationInvite(roomId, inviteRole, 60));
      } catch (value) {
        setError(
          value instanceof Error
            ? value.message
            : "Invitation could not be created.",
        );
      }
    },
    revoke = async (member: CollaborationMember) => {
      if (
        !window.confirm(
          `Revoke ${member.subjectId} from this collaboration room?`,
        )
      )
        return;
      try {
        const value = await revokeCollaborationMember(roomId, member.subjectId);
        setMembers(value.members);
      } catch (value) {
        setError(
          value instanceof Error
            ? value.message
            : "Collaborator could not be revoked.",
        );
      }
    },
    sendChat = () => {
      if (!message.trim() || socket.current?.readyState !== WebSocket.OPEN)
        return;
      socket.current.send(
        JSON.stringify({ type: "chat", text: message.trim() }),
      );
      setMessage("");
    },
    checkpoint = async () => {
      if (conflict.current || socket.current?.readyState !== WebSocket.OPEN) return;
      try {
        const operationId = crypto.randomUUID(), originalSocket = socket.current, originalRoom = roomId;
        if (!updateLedger.current.beginCheckpoint(operationId)) return;
        setCheckpointPending(true); await prepareCollaborationCheckpoint(originalRoom, operationId);
        if (roomIdRef.current !== originalRoom || updateLedger.current.isPaused() || socket.current !== originalSocket || originalSocket.readyState !== WebSocket.OPEN) { pauseSharing(); return; }
        originalSocket.send(JSON.stringify({ type: "checkpoint", operationId }));
      } catch { pauseSharing(); }
    },
    inspectReceipts = async () => {
      if (!roomId || !updateLedger.current.isPaused() || receiptBusy) return;
      const originalRoom = roomId, pending = updateLedger.current.snapshot(), originalCheckpoint = updateLedger.current.checkpointId();
      setReceiptBusy(true);
      try {
        const results = await inspectCollaborationUpdates(pending, id => lookupCollaborationUpdate(originalRoom, id), async bytes => {
          const hash = await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes));
          return Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, "0")).join("");
        });
        let checkpointResult: CollaborationCheckpointReceipt | undefined;
        if (originalCheckpoint) {
          let receipt: unknown;
          try { receipt = await lookupCollaborationCheckpoint(originalRoom, originalCheckpoint); } catch { /* Still unknown. */ }
          checkpointResult = inspectCollaborationCheckpoint(originalCheckpoint, receipt);
        }
        if (roomIdRef.current === originalRoom && updateLedger.current.isPaused()) {
          setReceiptResults(results);
          if (originalCheckpoint === updateLedger.current.checkpointId()) setCheckpointReceipt(checkpointResult);
        }
      } finally { if (roomIdRef.current === originalRoom) setReceiptBusy(false); }
    },
    completeCheckpoint = async () => {
      const id = updateLedger.current.checkpointId(), originalRoom = roomId;
      if (!id || !originalRoom || receiptBusy || checkpointRecoveryStarted.current || checkpointReceipt?.id !== id || checkpointReceipt.status !== "workspace-confirmed-room-unknown") return;
      checkpointRecoveryStarted.current = true; setReceiptBusy(true); setCheckpointRecoveryUnconfirmed(true);
      try {
        const result = await recoverCollaborationCheckpoint(originalRoom, id);
        if (roomIdRef.current === originalRoom && updateLedger.current.checkpointId() === id) {
          const receipt = inspectCollaborationCheckpoint(id, result); setCheckpointReceipt(receipt);
          if (receipt.status === "confirmed") setCheckpointRecoveryUnconfirmed(false);
        }
      } catch (value) {
        if (roomIdRef.current === originalRoom) setError(value instanceof Error ? value.message : "Checkpoint recovery remains unconfirmed.");
      } finally { if (roomIdRef.current === originalRoom) setReceiptBusy(false); }
    },
    resumeSharing = async () => {
      if (receiptBusy || conflict.current || resumeProof.current || resumeAcknowledgementStarted.current || !updateLedger.current.canResumeVerified(receiptResults, checkpointReceipt)) return;
      resumeAcknowledgementStarted.current = true; setReceiptBusy(true);
      try {
        for (const entry of updateLedger.current.snapshot()) {
          const acknowledgedKey = `${roomId}:${entry.id}`;
          if (acknowledgedIntents.current.has(acknowledgedKey)) continue;
          const expected = entry.digest || (entry.update && Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(entry.update))), value => value.toString(16).padStart(2, "0")).join(""));
          if (!expected) throw new Error("Original update digest is unavailable.");
          await acknowledgeCollaborationUpdate(roomId, entry.id, expected);
          acknowledgedIntents.current.add(acknowledgedKey);
        }
        const checkpointId = updateLedger.current.checkpointId(), checkpointKey = `${roomId}:${checkpointId}`;
        if (checkpointId && !acknowledgedCheckpoints.current.has(checkpointKey)) {
          await acknowledgeCollaborationCheckpoint(roomId, checkpointId); acknowledgedCheckpoints.current.add(checkpointKey);
        }
      } catch (value) {
        setReceiptBusy(false); setError(value instanceof Error ? value.message : "Update acknowledgement remains unconfirmed."); return;
      }
      resumeAcknowledgementStarted.current = false; setReceiptBusy(false);
      // Retain the original ledger until the new connection is actually ready.
      // It then performs the normal local/shared comparison before publishing.
      resumeProof.current = { updates: receiptResults, checkpoint: checkpointReceipt };
      restarting.current = true; connected.current = false;
      setError(""); setStatus("reconnecting"); setReconnectTick(value => value + 1);
    },
    leave = async () => {
      try {
        if (conflict.current) throw new Error("Resolve the local and shared file differences before leaving. Both copies remain open.");
        if (updateLedger.current.isPaused() || updateLedger.current.pendingCount() || updateLedger.current.hasCheckpoint()) throw new Error("A shared update or checkpoint is unconfirmed. Keep this window open to retain the current edits.");
        await onLeave();
        socket.current?.close();
        setRoomId("");
        setInvite(undefined);
      } catch (value) {
        setError(
          value instanceof Error
            ? value.message
            : "Could not restore the last checkpoint.",
        );
      }
    };
  return (
    <section className="side-section collaboration-panel">
      <header>
        <strong>COLLABORATION</strong>
        <span className={status === "connected" ? "collab-online" : ""}>
          {status}
        </span>
      </header>
      {!roomId ? (
        <div className="collab-start">
          <p>
            Create a CRDT room for this workspace or redeem a single-use
            invitation. Every participant still needs a signed product session.
          </p>
          <Button onClick={create}>Share this workspace</Button>
          <label>
            Invitation token
            <input
              value={joinToken}
              onChange={(event) => setJoinToken(event.target.value)}
              placeholder="Paste 43-character token"
            />
          </label>
          <Button
            variant="secondary"
            disabled={joinToken.trim().length !== 43}
            onClick={join}
          >
            Join workspace
          </Button>
        </div>
      ) : (
        <>
          <div className="collab-summary">
            <strong>{role?.toUpperCase()}</strong>
            <code>{roomId}</code>
            <Button variant="ghost" onClick={leave}>
              Disconnect
            </Button>
          </div>
          {role === "owner" && (
            <>
              <div className="collab-invite">
                <label>
                  Invite role
                  <select
                    value={inviteRole}
                    onChange={(event) =>
                      setInviteRole(
                        event.target.value as Exclude<
                          CollaborationRole,
                          "owner"
                        >,
                      )
                    }
                  >
                    <option value="editor">Editor</option>
                    <option value="reviewer">Reviewer</option>
                    <option value="viewer">Viewer</option>
                    <option value="terminal">Terminal collaborator</option>
                  </select>
                </label>
                <Button onClick={makeInvite}>Create one-time invite</Button>
                {invite && (
                  <div className="invite-token">
                    <code>{invite.token}</code>
                    <span>
                      Expires {new Date(invite.expiresAt).toLocaleTimeString()}
                    </span>
                    <Button
                      variant="secondary"
                      onClick={() =>
                        navigator.clipboard.writeText(invite.token)
                      }
                    >
                      Copy token
                    </Button>
                  </div>
                )}
              </div>
              <div className="collab-members">
                <strong>ACCESS · {members.length}</strong>
                {members.map((member) => (
                  <div key={member.subjectId}>
                    <span>{member.subjectId}</span>
                    <em>{member.role}</em>
                    {member.role !== "owner" && (
                      <Button variant="ghost" onClick={() => revoke(member)}>
                        Revoke
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
          <div className="collab-people">
            <strong>ONLINE · {participants.length}</strong>
            {participants.map((item) => (
              <div key={item.clientId}>
                <i />
                <span>{item.name || item.clientId.slice(0, 8)}</span>
                <em>{item.role}</em>
              </div>
            ))}
          </div>
          <div className="collab-chat">
            <strong>ROOM CHAT</strong>
            <div>
              {chat.length ? (
                chat.map((item, index) => (
                  <p key={`${item.clientId}:${item.sentAt}:${index}`}>
                    <b>{item.role}</b> {item.text}
                  </p>
                ))
              ) : (
                <p className="muted">No messages yet.</p>
              )}
            </div>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                sendChat();
              }}
            >
              <input
                value={message}
                onChange={(event) => setMessage(event.target.value)}
                placeholder="Message collaborators"
              />
              <Button type="submit" disabled={!message.trim()}>
                Send
              </Button>
            </form>
          </div>
          {role && WRITERS.has(role) && (
            <Button variant="default" onClick={() => { void checkpoint(); }} disabled={Boolean(conflictFiles) || sharingUnconfirmed || pendingUpdates > 0 || checkpointPending}>
              Checkpoint shared changes
            </Button>
          )}
        </>
      )}
      {sharingUnconfirmed && <div role="alert" className="collab-error">
        A shared update or checkpoint is unconfirmed. Sharing and automatic reconnect are paused; keep this window open to retain the current edits.
        {(pendingUpdates > 0 || checkpointPending) && <Button onClick={() => { void inspectReceipts(); }} disabled={receiptBusy}>{receiptBusy ? "Checking confirmations…" : "Check confirmations"}</Button>}
        {receiptResults.map(result => <div key={result.id}>{result.id}: {result.status === "confirmed" ? "confirmed" : result.status === "mismatch" ? "receipt does not match" : "still unknown"}</div>)}
        {checkpointPending && <div>{checkpointReceipt ? checkpointReceipt.status === "confirmed" ? "The original checkpoint is confirmed." : checkpointReceipt.status === "workspace-confirmed-room-unknown" ? "Workspace checkpoint is confirmed; collaboration room completion remains unknown." : checkpointReceipt.status === "mismatch" ? "The checkpoint receipt does not match." : "The checkpoint remains unknown." : "The checkpoint remains unconfirmed."}</div>}
        {checkpointReceipt?.status === "workspace-confirmed-room-unknown" && !checkpointRecoveryUnconfirmed && <Button onClick={() => { void completeCheckpoint(); }} disabled={receiptBusy}>Complete original checkpoint</Button>}
        {checkpointRecoveryUnconfirmed && <div>Checkpoint completion is unconfirmed; check its original status before taking further action.</div>}
        {!conflictFiles && updateLedger.current.canResumeVerified(receiptResults, checkpointReceipt) && <Button onClick={() => { void resumeSharing(); }} disabled={receiptBusy || resumeAcknowledgementStarted.current}>Reconnect after confirmation</Button>}
      </div>}
      {!sharingUnconfirmed && (pendingUpdates > 0 || checkpointPending) && <div role="status">Waiting for the shared {checkpointPending ? "checkpoint" : "updates"} to be confirmed.</div>}
      {conflictFiles && <div role="alert" className="collab-error">
        Local and shared files differ. Automatic sharing and checkpointing are paused; local edits remain in the editor.
        <details><summary>View shared files</summary>{Object.entries(conflictFiles).map(([path, content]) => <section key={path}><strong>{path}</strong><pre>{content}</pre></section>)}</details>
        <Button onClick={() => {
          const remote = document.current && readFiles(document.current);
          if (remote && remoteCallback.current(remote, null) && finishVerifiedResume()) { conflict.current = false; setConflictFiles(null); setError(""); setSyncEpoch(value => value + 1); }
          else setError("The editor and shared files still differ. Reconcile them before resuming.");
        }}>Resume when files match</Button>
      </div>}
      {error && <div className="collab-error">{error}</div>}
      <div className="honest-boundary">
        Text updates are CRDT merged. Earlier clients may have unrecorded operations. Presence is ephemeral. Disconnected rooms
        retry after 1.5 seconds and revalidate durable access first. Terminal
        input remains separately permissioned and off by default.
      </div>
    </section>
  );
}

function upsert(values: Participant[], next: Participant) {
  const index = values.findIndex((item) => item.clientId === next.clientId);
  return index < 0
    ? [...values, next]
    : values.map((item, at) => (at === index ? { ...item, ...next } : item));
}
function toBase64(value: Uint8Array) {
  let binary = "";
  for (let index = 0; index < value.length; index += 0x8000)
    binary += String.fromCharCode(...value.subarray(index, index + 0x8000));
  return btoa(binary);
}
function fromBase64(value: string) {
  const binary = atob(value),
    output = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++)
    output[index] = binary.charCodeAt(index);
  return output;
}
