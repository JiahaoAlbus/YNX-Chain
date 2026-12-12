//go:build darwin || linux

package ownednode

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
	"golang.org/x/sys/unix"
)

const stopOriginalReceiptVersion = "YNX-NETWORK-STOP-RECEIPT/v1"

type originalStopReceipt struct {
	Version      string `json:"version"`
	OperationID  string `json:"operationID"`
	RunID        string `json:"runID"`
	IntentDigest string `json:"intentDigest"`
	State        string `json:"state"`
	Wait         string `json:"wait"`
}

// stopOriginal is intentionally unreachable while qualification is false.
// The caller cannot supply a process handle or completion proof. Only the
// exact manager-owned child selected while staging is eligible for a receipt.
func (m *Manager) stopOriginal(ctx context.Context, peer localipc.Peer, id string, intent Intent, run string, approval *Approval) error {
	if !originalStopRecoveryQualified() {
		return errStopOriginalClosed
	}
	if ctx == nil {
		return ErrConsent
	}
	m.mu.Lock()
	h, existing, err := m.stageOriginalStopLocked(peer, id, intent, run)
	if err == nil && !existing {
		err = m.installOriginalFenceLocked(h)
	}
	m.mu.Unlock()
	if err != nil {
		return err
	}
	if existing {
		return ErrReconcile
	} // Query original; never dispatch it again.
	err = m.stopWithOriginal(ctx, peer, intent, approval, h)
	if err != nil {
		return err
	} // No inferred outcome from the current node state.
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.finishOriginalStopLocked(h)
}

func (m *Manager) finishOriginalStopLocked(h *originalStopHandle) error {
	if !originalStopRecoveryQualified() || h == nil || h.owner != m || h.child == nil {
		return errStopOriginalClosed
	}
	r := h.child
	select {
	case <-r.done:
	default:
		return ErrReconcile
	}
	if m.closed || m.released || m.rootUnchanged() != nil || m.checkStateFile() != nil || m.process != nil || m.state.Stage != "stopped" || m.state.RunID != h.record.RunID || m.state.Generation <= h.record.Intent.Generation || r.runID != h.record.RunID || !r.stopRequested || r.waitErr != nil || r.terminateErr != nil {
		return ErrReconcile
	}
	original, err := m.originalStopReadLocked(h.record.OperationID)
	if err != nil || original != h.record {
		return ErrReconcile
	}
	receipt := originalStopReceipt{Version: stopOriginalReceiptVersion, OperationID: original.OperationID, RunID: original.RunID, IntentDigest: original.IntentDigest, State: "COMPLETED", Wait: "ORIGINAL_CHILD_WAIT_OBSERVED"}
	raw, err := json.Marshal(receipt)
	if err != nil || len(raw) > stopOriginalRecordLimit {
		return ErrCapacity
	}
	return m.publishOriginalStopReceiptLocked(receipt.OperationID, raw)
}

func (m *Manager) publishOriginalStopReceiptLocked(id string, raw []byte) error {
	if !stopOriginalID.MatchString(id) || len(raw) == 0 || len(raw) > stopOriginalRecordLimit || m.rootUnchanged() != nil {
		return ErrUnsafePath
	}
	name := "stop-receipt-" + id + ".json"
	pending := ".stop-receipt-" + id + ".pending"
	fd, err := unix.Openat(int(m.rootLock.Fd()), pending, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0600)
	if err != nil {
		return err
	}
	f := os.NewFile(uintptr(fd), pending)
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !validManagerLock(info, m.uid) {
		return ErrUnsafePath
	}
	n, err := f.Write(raw)
	if err != nil {
		return err
	}
	if n != len(raw) {
		return io.ErrShortWrite
	}
	if err = syncOriginalStopFile(f); err != nil {
		return err
	}
	if err = m.rootUnchanged(); err != nil {
		return err
	}
	if err = unix.Linkat(int(m.rootLock.Fd()), pending, int(m.rootLock.Fd()), name, 0); err != nil {
		return err
	}
	if err = m.rootLock.Sync(); err != nil {
		return err
	}
	if err = unix.Unlinkat(int(m.rootLock.Fd()), pending, 0); err != nil {
		return err
	}
	if err = m.rootLock.Sync(); err != nil {
		return err
	}
	return nil
}

// originalStopReceiptReadLocked uses only the stored original; it never
// reconstructs an operation from the current node status or schedules work.
func (m *Manager) originalStopReceiptReadLocked(id string) (originalStopReceipt, error) {
	original, err := m.originalStopReadLocked(id)
	if err != nil {
		return originalStopReceipt{}, err
	}
	return m.originalStopReceiptReadForOriginalLocked(original)
}

// The caller supplies the already checked original, so receipt validation
// cannot switch to a different same-ID record during a second lookup.
func (m *Manager) originalStopReceiptReadForOriginalLocked(original originalStopRecord) (originalStopReceipt, error) {
	var receipt originalStopReceipt
	name := "stop-receipt-" + original.OperationID + ".json"
	fd, err := unix.Openat(int(m.rootLock.Fd()), name, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK|unix.O_CLOEXEC, 0)
	if err != nil {
		return receipt, err
	}
	f := os.NewFile(uintptr(fd), name)
	defer f.Close()
	before, err := f.Stat()
	if err != nil || !validManagerLock(before, m.uid) || before.Size() <= 0 || before.Size() > stopOriginalRecordLimit {
		return receipt, ErrUnsafePath
	}
	raw, err := io.ReadAll(io.LimitReader(f, stopOriginalRecordLimit+1))
	if err != nil || int64(len(raw)) != before.Size() {
		return receipt, ErrUnsafePath
	}
	after, err := f.Stat()
	if err != nil || !sameManagerLockSnapshot(before, after) {
		return receipt, ErrUnsafePath
	}
	named, err := os.Lstat(filepath.Join(m.directory, name))
	if err != nil || !sameManagerLockSnapshot(before, named) || m.rootUnchanged() != nil {
		return receipt, ErrUnsafePath
	}
	if strictRecord(raw, &receipt) != nil || receipt.Version != stopOriginalReceiptVersion || receipt.OperationID != original.OperationID || receipt.RunID != original.RunID || receipt.IntentDigest != original.IntentDigest || receipt.State != "COMPLETED" || receipt.Wait != "ORIGINAL_CHILD_WAIT_OBSERVED" {
		return originalStopReceipt{}, ErrUnsafePath
	}
	canonical, err := json.Marshal(receipt)
	if err != nil || !bytes.Equal(canonical, raw) {
		return originalStopReceipt{}, ErrUnsafePath
	}
	return receipt, nil
}

// Absence or unsafe receipt is never interpreted as NOT_SENT, success or a
// permit to reissue. An unqualified binary also does not expose these values.
func (m *Manager) originalStopLookupLocked(id string) (string, error) {
	if !originalStopRecoveryQualified() {
		return "", errStopOriginalClosed
	}
	if _, err := m.originalStopReadLocked(id); err != nil {
		return "", err
	}
	if _, err := m.originalStopReceiptReadLocked(id); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return "UNKNOWN", nil
		}
		return "UNKNOWN", err
	}
	return "COMPLETED", nil
}

// OriginalStopRecoveryAvailable stays false until old-version exclusion,
// transport identity, original receipt recovery and crash windows are proven.
func OriginalStopRecoveryAvailable() bool { return originalStopRecoveryQualified() }

// OriginalStopBindingMatches checks shared semantics; the hash is not a
// signature, approval, or proof that any action was performed.
func OriginalStopBindingMatches(id string, intent Intent, run, binding string) bool {
	digest, err := originalStopBindingDigest(id, intent, run)
	return err == nil && digest == binding
}

// StopOriginalNative reserves and fences the exact run before invoking the
// fixed native decision producer. A repeated ID cannot prompt or stop again.
// Any loss or error after reservation remains UNKNOWN and is never retried.
func (m *Manager) StopOriginalNative(ctx context.Context, peer localipc.Peer, id string, intent Intent, run, binding string, producer NativeDecisionProducer) error {
	if !originalStopRecoveryQualified() {
		return errStopOriginalClosed
	}
	if ctx == nil || producer == nil || !OriginalStopBindingMatches(id, intent, run, binding) {
		return ErrConsent
	}
	m.mu.Lock()
	h, existing, err := m.stageOriginalStopLocked(peer, id, intent, run)
	if err == nil && !existing {
		err = m.installOriginalFenceLocked(h)
	}
	m.mu.Unlock()
	if err != nil {
		return err
	}
	if existing {
		return ErrReconcile
	}
	approval, err := m.approveNativeWithOriginal(ctx, peer, intent, producer, h)
	if err != nil {
		return err
	}
	if err = m.stopWithOriginal(ctx, peer, intent, approval, h); err != nil {
		return err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.finishOriginalStopLocked(h)
}

// OriginalStopLookup never issues a new request or interprets node state as an
// outcome. Only qualified manager-owned original records may be projected.
func (m *Manager) OriginalStopLookup(peer localipc.Peer, id string) (string, error) {
	if !originalStopRecoveryQualified() {
		return "", errStopOriginalClosed
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.peerAllowed(peer); err != nil {
		return "", err
	}
	return m.originalStopLookupLocked(id)
}

// OriginalStopLookupBound reads the same original and checks the semantic
// binding before projecting its receipt. A mismatch cannot authorize a retry.
func (m *Manager) OriginalStopLookupBound(peer localipc.Peer, id, binding string) (OriginalStopBoundResult, error) {
	var out OriginalStopBoundResult
	if !originalStopRecoveryQualified() {
		return out, errStopOriginalClosed
	}
	if !stopOriginalID.MatchString(id) || !stopOriginalSHA.MatchString(binding) {
		return out, ErrReconcile
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.peerAllowed(peer); err != nil {
		return out, err
	}
	original, err := m.originalStopReadLocked(id)
	if err != nil {
		return out, err
	}
	if original.IntentDigest != binding {
		return out, ErrReconcile
	}
	// Verify the receipt against this captured original, not a second lookup
	// that could observe a different same-ID record between reads.
	state := "UNKNOWN"
	if _, err = m.originalStopReceiptReadForOriginalLocked(original); err == nil {
		state = "COMPLETED"
	} else if !errors.Is(err, os.ErrNotExist) {
		return out, err
	}
	current, err := m.originalStopReadLocked(id)
	if err != nil || current != original {
		return out, ErrReconcile
	}
	return OriginalStopBoundResult{OperationID: original.OperationID, BindingSHA256: original.IntentDigest, State: state}, nil
}
