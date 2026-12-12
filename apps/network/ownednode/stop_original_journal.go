//go:build darwin || linux

package ownednode

// Original-operation persistence candidate. It is deliberately not registered
// with the helper IPC and does not call Stop: old releases do not fence these
// records after rollback, and the original host wire is not preserved by the
// current IPC decoder. Do not use this file as an activation gate.
import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
	"golang.org/x/sys/unix"
)

const stopOriginalRecordVersion = "YNX-NETWORK-STOP-ORIGINAL/v2"
const stopOriginalRecordLimit = 4096

var stopOriginalID = regexp.MustCompile(`^n_[0-9a-f]{32}$`)
var stopOriginalRunID = regexp.MustCompile(`^[0-9a-f]{48}$`)
var stopOriginalSHA = regexp.MustCompile(`^[0-9a-f]{64}$`)
var errStopOriginalConflict = errors.New("original stop identity conflict; prior record preserved")
var errStopOriginalClosed = errors.New("original stop recovery is not qualified")

type originalStopRecord struct {
	Version     string `json:"version"`
	OperationID string `json:"operationID"`
	Intent      Intent `json:"intent"`
	RunID       string `json:"runID"`
	// Digest binds the original ID, intent and run with the shared v2 encoding. It is not a signature, source
	// identity, approval, exact host-wire digest, or proof of completion.
	IntentDigest string `json:"intentDigest"`
	State        string `json:"state"`
}

type originalStopHandle struct {
	owner  *Manager
	record originalStopRecord
	child  *child
}

func originalStopRecordFor(id string, intent Intent, run string) (originalStopRecord, error) {
	if !stopOriginalID.MatchString(id) || !stopOriginalRunID.MatchString(run) || !stopOriginalRunID.MatchString(intent.ManagerID) || !stopOriginalSHA.MatchString(intent.ArtifactSHA256) || intent.Generation == 0 || intent.Action != "stop" || intent.NodeID != NodeID {
		return originalStopRecord{}, errStopOriginalConflict
	}
	digest, err := originalStopBindingDigest(id, intent, run)
	if err != nil {
		return originalStopRecord{}, err
	}
	return originalStopRecord{Version: stopOriginalRecordVersion, OperationID: id, Intent: intent, RunID: run, IntentDigest: digest, State: "UNKNOWN"}, nil
}

// stageOriginalStopLocked requires the actual manager lock and the exact
// currently held native run. A matching original returns existing=true and is
// never permission to send or stop again. This helper is not an IPC entry.
func (m *Manager) stageOriginalStopLocked(peer localipc.Peer, id string, intent Intent, run string) (*originalStopHandle, bool, error) {
	if m.closed || m.released || m.rootLock == nil || m.lock == nil {
		return nil, false, ErrClosed
	}
	if err := m.peerAllowed(peer); err != nil {
		return nil, false, err
	}
	if err := m.rootUnchanged(); err != nil {
		return nil, false, err
	}
	if err := m.checkStateFile(); err != nil {
		return nil, false, err
	}
	current, err := m.intent(peer, "stop", "")
	if err != nil {
		return nil, false, err
	}
	if current != intent || m.process == nil || m.state.Stage != "running" || m.state.RunID != run || m.process.runID != run {
		return nil, false, ErrReconcile
	}
	record, err := originalStopRecordFor(id, intent, run)
	if err != nil {
		return nil, false, err
	}
	raw, err := json.Marshal(record)
	if err != nil || len(raw) > stopOriginalRecordLimit {
		return nil, false, ErrCapacity
	}
	existing, err := m.originalStopReadLocked(id)
	if err == nil {
		if existing != record {
			return nil, false, errStopOriginalConflict
		}
		return nil, true, nil // Original may already have entered; never manufacture a handle.
	}
	if !errors.Is(err, os.ErrNotExist) {
		return nil, false, err
	}
	if err = m.originalStopRunAvailableLocked(id, run); err != nil {
		return nil, false, err
	}
	if err = m.createOriginalStopLocked(id, raw); err != nil {
		return nil, false, err
	}
	return &originalStopHandle{owner: m, record: record, child: m.process}, false, nil
}

// Read is deliberately bounded and read-only. Missing/corrupt/unsafe records
// are not proof of NOT_SENT. The caller may only project UNKNOWN.
func (m *Manager) originalStopReadLocked(id string) (originalStopRecord, error) {
	var record originalStopRecord
	if !stopOriginalID.MatchString(id) {
		return record, errStopOriginalConflict
	}
	if err := m.rootUnchanged(); err != nil {
		return record, err
	}
	name := "stop-original-" + id + ".json"
	fd, err := unix.Openat(int(m.rootLock.Fd()), name, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK|unix.O_CLOEXEC, 0)
	if err != nil {
		return record, err
	}
	f := os.NewFile(uintptr(fd), name)
	defer f.Close()
	before, err := f.Stat()
	if err != nil || !validManagerLock(before, m.uid) || before.Size() <= 0 || before.Size() > stopOriginalRecordLimit {
		return record, ErrUnsafePath
	}
	raw, err := io.ReadAll(io.LimitReader(f, stopOriginalRecordLimit+1))
	if err != nil || int64(len(raw)) != before.Size() {
		return record, ErrUnsafePath
	}
	after, err := f.Stat()
	if err != nil || !sameManagerLockSnapshot(before, after) || m.rootUnchanged() != nil {
		return record, ErrUnsafePath
	}
	named, nameErr := os.Lstat(filepath.Join(m.directory, name))
	if nameErr != nil || !sameManagerLockSnapshot(before, named) || m.rootUnchanged() != nil {
		return record, ErrUnsafePath
	}
	if strictRecord(raw, &record) != nil || record.Version != stopOriginalRecordVersion || record.OperationID != id || record.State != "UNKNOWN" {
		return originalStopRecord{}, ErrUnsafePath
	}
	wanted, err := originalStopRecordFor(record.OperationID, record.Intent, record.RunID)
	if err != nil || wanted != record {
		return originalStopRecord{}, ErrUnsafePath
	}
	return record, nil
}

// Atomic no-replace creation. Any unexpected temporary or destination file is
// preserved and blocks the attempt. A reported failure is never retry advice.
func (m *Manager) createOriginalStopLocked(id string, raw []byte) error {
	if !stopOriginalID.MatchString(id) || len(raw) == 0 || len(raw) > stopOriginalRecordLimit || m.rootUnchanged() != nil {
		return ErrUnsafePath
	}
	name := "stop-original-" + id + ".json"
	pending := ".stop-original-" + id + ".pending"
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
	got, err := m.originalStopReadLocked(id)
	if err != nil {
		return err
	}
	encoded, err := json.Marshal(got)
	if err != nil || !bytes.Equal(encoded, raw) {
		return ErrUnsafePath
	}
	return nil
}

// Hard off until original host bytes, old-version exclusion, crash-safe storage,
// native provider binding and same-original Wait receipt all pass end-to-end.
func originalStopRecoveryQualified() bool { return false }

// A different original on the same run cannot be staged while any prior
// original record remains unresolved. Malformed names, unsafe records or
// unfinished publication are fail-closed, not evidence that no action ran.
func (m *Manager) originalStopRunAvailableLocked(id, run string) error {
	if !stopOriginalID.MatchString(id) || !stopOriginalRunID.MatchString(run) || m.rootUnchanged() != nil {
		return ErrUnsafePath
	}
	dir, err := openManagerRoot(m.directory)
	if err != nil {
		return err
	}
	defer dir.Close()
	held, err := dir.Stat()
	if err != nil || !os.SameFile(held, m.rootInfo) {
		return ErrUnsafePath
	}
	entries, err := dir.ReadDir(4097)
	if err != nil && err != io.EOF {
		return err
	}
	if len(entries) > 4096 {
		return ErrCapacity
	}
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".stop-original-") {
			return ErrReconcile
		}
		if !strings.HasPrefix(name, "stop-original-") {
			continue
		}
		if !strings.HasSuffix(name, ".json") {
			return ErrUnsafePath
		}
		other := strings.TrimSuffix(strings.TrimPrefix(name, "stop-original-"), ".json")
		if !stopOriginalID.MatchString(other) {
			return ErrUnsafePath
		}
		record, readErr := m.originalStopReadLocked(other)
		if readErr != nil {
			return readErr
		}
		if record.Intent.ManagerID != m.state.ManagerID {
			return ErrUnsafePath
		}
		if other != id && record.RunID == run {
			return errStopOriginalConflict
		}
	}
	return m.rootUnchanged()
}
