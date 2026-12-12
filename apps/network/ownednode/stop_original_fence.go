//go:build darwin || linux

package ownednode

// Isolated, disabled original-journal fence candidate. An old binary that
// rejects unknown manager fields may refuse this journal, but that observation
// has only been made for a specific old QA binary. No release is qualified.
import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"reflect"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
	"golang.org/x/sys/unix"
)

const originalFenceVersion = "YNX-NETWORK-STOP-FENCE/v1"
const originalFencePreimage = "stop-fence-original-manager.json"
const originalFencePreimagePending = ".stop-fence-original-manager.pending"
const originalFenceJournalPending = ".stop-fence-manager.pending"

type originalStopFence struct {
	Version        string `json:"version"`
	OperationID    string `json:"operationID"`
	BindingSHA256  string `json:"bindingSHA256"`
	PreimageSHA256 string `json:"preimageSHA256"`
}

type originalFenceRecovery struct {
	OperationID   string
	BindingSHA256 string
	State         string // Always UNKNOWN; never an authorization or receipt.
}

func originalFenceSHA(raw []byte) string { h := sha256.Sum256(raw); return hex.EncodeToString(h[:]) }
func validOriginalFence(f originalStopFence) bool {
	return f.Version == originalFenceVersion && stopOriginalID.MatchString(f.OperationID) && stopOriginalSHA.MatchString(f.BindingSHA256) && stopOriginalSHA.MatchString(f.PreimageSHA256)
}

// Install is unreachable until old-version exclusion and the complete original
// execution protocol are qualified. It stores exact prior manager bytes before
// any replacement and never deletes preimages or partially written files.
func (m *Manager) installOriginalFenceLocked(h *originalStopHandle) error {
	if !originalStopRecoveryQualified() {
		return errStopOriginalClosed
	}
	if h == nil || h.owner != m || h.child == nil || m.closed || m.released || m.rootLock == nil || m.lock == nil {
		return ErrReconcile
	}
	if m.rootUnchanged() != nil || m.checkStateFile() != nil || m.process != h.child || m.state.RunID != h.record.RunID || m.state.Stage != "running" {
		return ErrReconcile
	}
	original, originalErr := m.originalStopReadLocked(h.record.OperationID)
	if originalErr != nil || original != h.record {
		return ErrReconcile
	}
	previous := append([]byte(nil), m.stateRaw...)
	if len(previous) == 0 || len(previous) > stateRecordLimit {
		return ErrUnsafePath
	}
	var before persistentState
	expected, marshalErr := json.Marshal(m.state)
	if marshalErr != nil || strictRecord(previous, &before) != nil || !bytes.Equal(expected, previous) {
		return ErrUnsafePath
	}
	fence := originalStopFence{Version: originalFenceVersion, OperationID: h.record.OperationID, BindingSHA256: h.record.IntentDigest, PreimageSHA256: originalFenceSHA(previous)}
	if !validOriginalFence(fence) {
		return ErrUnsafePath
	}
	if err := m.publishFencePreimageLocked(previous); err != nil {
		return err
	}
	// Check the exact preimage and lock again before creating a replacement.
	if m.rootUnchanged() != nil || m.checkStateFile() != nil || !bytes.Equal(previous, m.stateRaw) {
		return ErrUnsafePath
	}
	fenceBytes, err := json.Marshal(fence)
	if err != nil {
		return err
	}
	next := before
	next.StopOriginalFence = fenceBytes
	fenced, err := json.Marshal(next)
	if err != nil || len(fenced) > stateRecordLimit {
		return ErrCapacity
	}
	fd, err := unix.Openat(int(m.rootLock.Fd()), originalFenceJournalPending, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0600)
	if err != nil {
		return err
	}
	pending := os.NewFile(uintptr(fd), originalFenceJournalPending)
	defer pending.Close()
	info, err := pending.Stat()
	if err != nil || !validManagerLock(info, m.uid) {
		return ErrUnsafePath
	}
	n, err := pending.Write(fenced)
	if err != nil {
		return err
	}
	if n != len(fenced) {
		return io.ErrShortWrite
	}
	if err = syncOriginalStopFile(pending); err != nil {
		return err
	}
	written, err := pending.Stat()
	if err != nil || !validManagerLock(written, m.uid) || !os.SameFile(info, written) || written.Size() != int64(len(fenced)) {
		return ErrUnsafePath
	}
	if m.rootUnchanged() != nil || m.checkStateFile() != nil {
		return ErrUnsafePath
	}
	// This replacement must not be enabled until the held-lock/rename boundary,
	// full-sync guarantees and older binaries have passed crash/rollback testing.
	if err = unix.Renameat(int(m.rootLock.Fd()), originalFenceJournalPending, int(m.rootLock.Fd()), stateName); err != nil {
		return err
	}
	if err = m.rootLock.Sync(); err != nil {
		return err
	}
	actual, actualInfo, err := readOwnedFile(filepath.Join(m.directory, stateName), m.uid, stateRecordLimit)
	if err != nil || !validManagerLock(actualInfo, m.uid) || !os.SameFile(written, actualInfo) || !bytes.Equal(actual, fenced) || m.rootUnchanged() != nil {
		return ErrUnsafePath
	}
	m.stateInfo = actualInfo
	m.stateRaw = append([]byte(nil), fenced...)
	m.state = next
	return nil
}

func (m *Manager) publishFencePreimageLocked(raw []byte) error {
	if len(raw) == 0 || len(raw) > stateRecordLimit || m.rootUnchanged() != nil {
		return ErrUnsafePath
	}
	fd, err := unix.Openat(int(m.rootLock.Fd()), originalFencePreimagePending, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0600)
	if err != nil {
		return err
	}
	f := os.NewFile(uintptr(fd), originalFencePreimagePending)
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !validManagerLock(st, m.uid) {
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
	if m.rootUnchanged() != nil {
		return ErrUnsafePath
	}
	if err = unix.Linkat(int(m.rootLock.Fd()), originalFencePreimagePending, int(m.rootLock.Fd()), originalFencePreimage, 0); err != nil {
		return err
	}
	if err = m.rootLock.Sync(); err != nil {
		return err
	}
	if err = unix.Unlinkat(int(m.rootLock.Fd()), originalFencePreimagePending, 0); err != nil {
		return err
	}
	return m.rootLock.Sync()
}

// originalFenceFileUnchanged reopens the named file and compares both its
// validated bytes and its file snapshot. This is consistency, not authentication.
func originalFenceFileUnchanged(path string, uid uint32, raw []byte, info os.FileInfo) bool {
	now, nowInfo, err := readOwnedFile(path, uid, stopOriginalRecordLimit)
	return err == nil && validManagerLock(nowInfo, uid) && sameManagerLockSnapshot(info, nowInfo) && bytes.Equal(raw, now)
}

// readOriginalFence is a cold read-only inspection. It acquires both existing
// manager locks, validates exact paths and the immutable preimage, and returns
// only UNKNOWN. It never repairs or restores any file or retries an operation.
func readOriginalFence(directory string) (originalFenceRecovery, error) {
	var out originalFenceRecovery
	if !platformSupported() || filepath.Base(directory) != DirectoryName || os.Geteuid() < 0 {
		return out, ErrUnsafePath
	}
	uid := uint32(os.Geteuid())
	rootInfo, err := privateDir(directory, uid, false)
	if err != nil {
		return out, err
	}
	root, err := openManagerRoot(directory)
	if err != nil {
		return out, err
	}
	defer root.Close()
	held, err := root.Stat()
	if err != nil || !os.SameFile(rootInfo, held) || identity(rootInfo) != identity(held) {
		return out, ErrUnsafePath
	}
	if err = lockFile(root); err != nil {
		return out, err
	}
	lock, err := openManagerLock(root, false)
	if err != nil {
		return out, err
	}
	defer lock.Close()
	lockInfo, err := lock.Stat()
	if err != nil || !validManagerLock(lockInfo, uid) {
		return out, ErrUnsafePath
	}
	if err = lockFile(lock); err != nil {
		return out, err
	}
	namedLock, err := os.Lstat(filepath.Join(directory, lockName))
	if err != nil || !sameManagerLockSnapshot(lockInfo, namedLock) {
		return out, ErrUnsafePath
	}
	markerRaw, markerInfo, err := readOwnedFile(filepath.Join(directory, lockName), uid, managerLockLimit)
	if err != nil || !sameManagerLockSnapshot(lockInfo, markerInfo) {
		return out, ErrUnsafePath
	}
	var marker lockRecord
	if strictRecord(markerRaw, &marker) != nil || marker.Version != stateVersion {
		return out, ErrUnsafePath
	}
	current, currentInfo, err := readOwnedFile(filepath.Join(directory, stateName), uid, stateRecordLimit)
	if err != nil {
		return out, err
	}
	if !validManagerLock(currentInfo, uid) {
		return out, ErrUnsafePath
	}
	var fenced persistentState
	var fence originalStopFence
	if strictRecord(current, &fenced) != nil || strictRecord(fenced.StopOriginalFence, &fence) != nil || !validOriginalFence(fence) || fenced.Version != stateVersion || fenced.NodeID != NodeID || marker.ManagerID != fenced.ManagerID {
		return out, ErrUnsafePath
	}
	preimage, preimageInfo, err := readOwnedFile(filepath.Join(directory, originalFencePreimage), uid, stateRecordLimit)
	if err != nil {
		return out, err
	}
	if !validManagerLock(preimageInfo, uid) {
		return out, ErrUnsafePath
	}
	if fenced.RootIdentity == nil || identity(rootInfo) != *fenced.RootIdentity {
		return out, ErrUnsafePath
	}
	for name, expected := range map[string]*FileIdentity{"bin": fenced.BinIdentity, "data": fenced.DataIdentity, "logs": fenced.LogsIdentity} {
		if expected == nil {
			continue
		}
		actual, e := privateDir(filepath.Join(directory, name), uid, false)
		if e != nil || identity(actual) != *expected {
			return out, ErrUnsafePath
		}
	}
	var before persistentState

	if strictRecord(preimage, &before) != nil || len(before.StopOriginalFence) != 0 || before.ManagerID != fenced.ManagerID || before.NodeID != fenced.NodeID || before.Version != fenced.Version || before.Mode != fenced.Mode || before.ArtifactSHA256 != fenced.ArtifactSHA256 || before.RunID != fenced.RunID || fenced.Generation < before.Generation || !reflect.DeepEqual(before.RootIdentity, fenced.RootIdentity) || !reflect.DeepEqual(before.BinIdentity, fenced.BinIdentity) || !reflect.DeepEqual(before.DataIdentity, fenced.DataIdentity) || originalFenceSHA(preimage) != fence.PreimageSHA256 {
		return out, ErrUnsafePath
	}
	// Reject a replaced manager marker or root across the read. A hash proves
	// consistency only; it does not authenticate an untrusted local writer.
	nowRoot, err := privateDir(directory, uid, false)
	if err != nil || !os.SameFile(rootInfo, nowRoot) || identity(rootInfo) != identity(nowRoot) {
		return out, ErrUnsafePath
	}
	namedLock, err = os.Lstat(filepath.Join(directory, lockName))
	if err != nil || !sameManagerLockSnapshot(lockInfo, namedLock) {
		return out, ErrUnsafePath
	}
	for _, name := range []string{originalFencePreimagePending, originalFenceJournalPending, ".stop-original-" + fence.OperationID + ".pending", ".stop-receipt-" + fence.OperationID + ".pending"} {
		if _, e := os.Lstat(filepath.Join(directory, name)); e == nil || !errors.Is(e, os.ErrNotExist) {
			return out, ErrUnsafePath
		}
	}
	state := "UNKNOWN"
	var receiptPath string
	var receiptRaw []byte
	var receiptInfo os.FileInfo
	// A receipt can only be projected when it binds the separately retained
	// original and the same stopped run. Missing material stays UNKNOWN.
	originalPath := filepath.Join(directory, "stop-original-"+fence.OperationID+".json")
	originalRaw, originalInfo, originalErr := readOwnedFile(originalPath, uid, stopOriginalRecordLimit)
	if originalErr != nil && !errors.Is(originalErr, os.ErrNotExist) {
		return out, originalErr
	}
	if originalErr == nil {
		var original originalStopRecord
		if !validManagerLock(originalInfo, uid) || strictRecord(originalRaw, &original) != nil || original.Version != stopOriginalRecordVersion || original.OperationID != fence.OperationID || original.IntentDigest != fence.BindingSHA256 || original.Intent.ManagerID != fenced.ManagerID || original.RunID != fenced.RunID {
			return out, ErrUnsafePath
		}
		want, e := originalStopRecordFor(original.OperationID, original.Intent, original.RunID)
		if e != nil || want != original {
			return out, ErrUnsafePath
		}
		receiptPath = filepath.Join(directory, "stop-receipt-"+fence.OperationID+".json")
		var receiptErr error
		receiptRaw, receiptInfo, receiptErr = readOwnedFile(receiptPath, uid, stopOriginalRecordLimit)
		if receiptErr != nil && !errors.Is(receiptErr, os.ErrNotExist) {
			return out, receiptErr
		}
		if receiptErr == nil {
			var receipt originalStopReceipt
			if !validManagerLock(receiptInfo, uid) || strictRecord(receiptRaw, &receipt) != nil || receipt.Version != stopOriginalReceiptVersion || receipt.OperationID != original.OperationID || receipt.RunID != original.RunID || receipt.IntentDigest != original.IntentDigest || receipt.State != "COMPLETED" || receipt.Wait != "ORIGINAL_CHILD_WAIT_OBSERVED" || fenced.Stage != "stopped" || fenced.Generation <= original.Intent.Generation {
				return out, ErrUnsafePath
			}
			state = "COMPLETED"
		}
	}
	nowRoot, err = privateDir(directory, uid, false)
	if err != nil || !os.SameFile(rootInfo, nowRoot) || identity(rootInfo) != identity(nowRoot) {
		return out, ErrUnsafePath
	}
	namedLock, err = os.Lstat(filepath.Join(directory, lockName))
	if err != nil || !sameManagerLockSnapshot(lockInfo, namedLock) {
		return out, ErrUnsafePath
	}
	nowCurrent, e := os.Lstat(filepath.Join(directory, stateName))
	if e != nil || !sameManagerLockSnapshot(currentInfo, nowCurrent) {
		return out, ErrUnsafePath
	}
	nowPreimage, e := os.Lstat(filepath.Join(directory, originalFencePreimage))
	if e != nil || !sameManagerLockSnapshot(preimageInfo, nowPreimage) {
		return out, ErrUnsafePath
	}
	if state == "COMPLETED" && (!originalFenceFileUnchanged(originalPath, uid, originalRaw, originalInfo) || !originalFenceFileUnchanged(receiptPath, uid, receiptRaw, receiptInfo)) {
		return out, ErrUnsafePath
	}
	return originalFenceRecovery{OperationID: fence.OperationID, BindingSHA256: fence.BindingSHA256, State: state}, nil

}

// Only the same in-memory original operation may pass the live fence. A cold
// process cannot reconstruct this handle, approval, or original child Wait.
func (m *Manager) originalStopPermitAllowed(h *originalStopHandle, action string) bool {
	if h == nil || h.owner != m || h.child == nil || m.process != h.child || action != "stop" || h.child.runID != h.record.RunID || m.rootUnchanged() != nil || m.checkStateFile() != nil {
		return false
	}
	var fence originalStopFence
	if strictRecord(m.state.StopOriginalFence, &fence) != nil || !validOriginalFence(fence) || fence.OperationID != h.record.OperationID || fence.BindingSHA256 != h.record.IntentDigest {
		return false
	}
	original, err := m.originalStopReadLocked(h.record.OperationID)
	if err != nil || original != h.record {
		return false
	}
	preimage, info, err := readOwnedFile(filepath.Join(m.directory, originalFencePreimage), m.uid, stateRecordLimit)
	return err == nil && validManagerLock(info, m.uid) && originalFenceSHA(preimage) == fence.PreimageSHA256
}

// OriginalStopColdLookup only reads the exact fenced original under both old
// manager locks. An unqualified build denies before touching its data.
func OriginalStopColdLookup(peer localipc.Peer, directory, id string) (string, error) {
	if !originalStopRecoveryQualified() {
		return "", errStopOriginalClosed
	}
	if !peer.Verified() || localipc.SameUID(uint32(os.Geteuid()), peer.UID()) != nil || !stopOriginalID.MatchString(id) {
		return "", ErrConsent
	}
	row, err := readOriginalFence(directory)
	if err != nil {
		return "", err
	}
	if row.OperationID != id {
		return "", ErrReconcile
	}
	return row.State, nil
}

// OriginalStopColdLookupBound validates the requested binding against the
// original fenced record; missing or mismatched evidence is not NOT_SENT.
func OriginalStopColdLookupBound(peer localipc.Peer, directory, id, binding string) (OriginalStopBoundResult, error) {
	var out OriginalStopBoundResult
	if !originalStopRecoveryQualified() {
		return out, errStopOriginalClosed
	}
	if !peer.Verified() || localipc.SameUID(uint32(os.Geteuid()), peer.UID()) != nil || !stopOriginalID.MatchString(id) || !stopOriginalSHA.MatchString(binding) {
		return out, ErrConsent
	}
	row, err := readOriginalFence(directory)
	if err != nil {
		return out, err
	}
	if row.OperationID != id || row.BindingSHA256 != binding {
		return out, ErrReconcile
	}
	return OriginalStopBoundResult{OperationID: row.OperationID, BindingSHA256: row.BindingSHA256, State: row.State}, nil
}
