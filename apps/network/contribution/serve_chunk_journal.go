package contribution

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/localstore"
	"github.com/JiahaoAlbus/YNX-Chain/internal/productstore"
)

const maxServeRecords = 128
const maxServeJournalBytes = 2 << 20

type serveOperation struct {
	cancel context.CancelFunc
	done   chan struct{}
}
type serveJournal struct {
	Version int                    `json:"version"`
	Stopped bool                   `json:"stopped"`
	Jobs    map[string]ServeRecord `json:"jobs"`
	Nonces  map[string]string      `json:"nonces"`
}
type serveFileSnapshot struct {
	info   os.FileInfo
	digest [32]byte
}

// ChunkServer owns a separate product-local journal, never a shared DB/schema.
// The private owner lock and byte/inode checks detect local replacement; they
// are not a cryptographic security boundary against the same operating user.
type ChunkServer struct {
	mu             sync.Mutex
	dir, path      string
	dirInfo        os.FileInfo
	files          map[string]serveFileSnapshot
	lock           *localstore.Lock
	store          *ObjectStore
	authority      ServeRequestAuthorizer
	data           serveJournal
	active         *serveOperation
	closing        bool
	closed         bool
	persistenceErr error
}

// OpenControlledChunkServer is only for isolated operator-controlled PUBLIC
// object tests until the original production request admission/transport exists.
// It schedules nothing on open, preserves UNKNOWN and never resumes a send.
func OpenControlledChunkServer(managedDir string, store *ObjectStore, authority ServeRequestAuthorizer) (*ChunkServer, error) {
	if authority == nil {
		return nil, ErrDenied
	}
	if store == nil || !filepath.IsAbs(managedDir) || filepath.Clean(managedDir) != managedDir {
		return nil, ErrInvalid
	}
	canonical, err := filepath.EvalSymlinks(managedDir)
	if err != nil || canonical != managedDir {
		return nil, ErrInvalid
	}
	info, err := os.Lstat(managedDir)
	if err != nil || !info.IsDir() || info.Mode().Perm() != 0700 || !processCurrentOwner(info) {
		return nil, ErrInvalid
	}
	path := filepath.Join(managedDir, "serve.json")
	if _, err = os.Lstat(path + ".owner"); err == nil {
		return nil, ErrConflict
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	lock, err := localstore.Acquire(path + ".owner.lock")
	if err != nil {
		return nil, err
	}
	s := &ChunkServer{dir: managedDir, path: path, dirInfo: info, files: make(map[string]serveFileSnapshot), lock: lock, store: store, authority: authority, data: serveJournal{Version: 1, Jobs: make(map[string]ServeRecord), Nonces: make(map[string]string)}}
	ok := false
	defer func() {
		if !ok {
			_ = lock.Close()
		}
	}()
	if err = s.captureFilesLocked(); err != nil {
		return nil, err
	}
	legacy, err := productstore.Load(path, &s.data)
	if err != nil || legacy {
		return nil, errors.Join(ErrInvalid, err)
	}
	if err = validateServeJournal(s.data); err != nil {
		return nil, err
	}
	// A backup is not permission to overwrite an unknown existing file or
	// recreate a missing primary. Only an actual preceding journal checkpoint
	// with the same immutable originals is owned by this journal.
	if s.files[path+".bak"].info != nil {
		if s.files[path].info == nil {
			return nil, ErrConflict
		}
		var backup serveJournal
		legacy, e := productstore.Load(path+".bak", &backup)
		if e != nil || legacy || validateServeJournal(backup) != nil || backup.Stopped && !s.data.Stopped {
			return nil, errors.Join(ErrInvalid, e)
		}
		for id, old := range backup.Jobs {
			current, exists := s.data.Jobs[id]
			if !exists || old.Work != current.Work || old.Request != current.Request || old.ReceiptID != current.ReceiptID || old.ObjectReceiptID != current.ObjectReceiptID || old.ClaimedAt != current.ClaimedAt {
				return nil, ErrConflict
			}
		}
	}
	if err = s.checkLocked(); err != nil {
		return nil, err
	}
	interrupted := false
	for id, rec := range s.data.Jobs {
		if rec.State == "STARTED" {
			rec.State = "UNKNOWN"
			rec.Failure = "PROCESS_INTERRUPTED"
			rec.WriteOutcomeUncertain = true
			rec.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
			s.data.Jobs[id] = rec
			interrupted = true
		}
	}
	if interrupted {
		if err = s.saveLocked(); err != nil {
			return nil, err
		}
	}
	ok = true
	return s, nil
}

func serveReceiptID(w Work, d ServeDescriptor) string {
	raw, _ := json.Marshal(struct {
		Work    Work            `json:"work"`
		Request ServeDescriptor `json:"request"`
	}{w, d})
	digest := sha256.Sum256(raw)
	return "serve-local:" + hex.EncodeToString(digest[:])
}
func newServeRecord(w Work, d ServeDescriptor, objectReceipt string, now time.Time) ServeRecord {
	at := now.UTC().Format(time.RFC3339Nano)
	return ServeRecord{ReceiptID: serveReceiptID(w, d), Class: SandboxClass, Work: w, Request: d, ObjectReceiptID: objectReceipt, State: "STARTED", ClaimedAt: at, UpdatedAt: at, Usage: ServeUsage{BytesRead: "0", BytesWritten: "0", WallMicros: "0"}, WriteOutcomeUncertain: true}
}

func validateServeJournal(data serveJournal) error {
	if data.Version != 1 || data.Jobs == nil || data.Nonces == nil || len(data.Jobs) > maxServeRecords || len(data.Nonces) != len(data.Jobs) {
		return ErrInvalid
	}
	for id, rec := range data.Jobs {
		input, err := json.Marshal(rec.Request)
		if err != nil {
			return ErrInvalid
		}
		d, b, err := decodeServe(rec.Work, input)
		if err != nil || id != rec.Work.Job || rec.ReceiptID != serveReceiptID(rec.Work, d) || rec.Class != SandboxClass || !validID(rec.ObjectReceiptID) || data.Nonces[nonceKey(d.Requester, d.RequestID)] != id || rec.Authority || rec.RemoteAcknowledged || rec.Usage.CPUServiceVerified {
			return ErrInvalid
		}
		read, e1 := strictUint(rec.Usage.BytesRead)
		written, e2 := strictUint(rec.Usage.BytesWritten)
		_, e3 := strictUint(rec.Usage.WallMicros)
		claimed, e4 := time.Parse(time.RFC3339Nano, rec.ClaimedAt)
		updated, e5 := time.Parse(time.RFC3339Nano, rec.UpdatedAt)
		if e1 != nil || e2 != nil || e3 != nil || e4 != nil || e5 != nil || updated.Before(claimed) || read > b.length || written > read {
			return ErrInvalid
		}
		switch rec.State {
		case "LOCAL_WRITTEN":
			if written != b.length || rec.Failure != "" || rec.WriteOutcomeUncertain {
				return ErrInvalid
			}
		case "STARTED":
			if !rec.WriteOutcomeUncertain || rec.Failure != "" {
				return ErrInvalid
			}
		case "UNKNOWN":
			if !rec.WriteOutcomeUncertain {
				return ErrInvalid
			}
			switch rec.Failure {
			case "PROCESS_INTERRUPTED", "CANCELLED", "DEADLINE", "STOPPED", "DENIED", "INVALID_REPORT", "LIMIT", "IO_OR_ADMISSION_FAILED", "PERSISTENCE_FAILED":
			default:
				return ErrInvalid
			}
		default:
			return ErrInvalid
		}
	}
	return nil
}

func serveSnapshot(path string) (serveFileSnapshot, error) {
	var out serveFileSnapshot
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	if !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || !processCurrentOwner(info) || info.Size() > maxServeJournalBytes {
		return out, ErrInvalid
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return out, err
	}
	after, err := os.Lstat(path)
	if err != nil || !os.SameFile(info, after) || info.Size() != after.Size() || len(raw) > maxServeJournalBytes {
		return out, ErrInvalid
	}
	return serveFileSnapshot{info: after, digest: sha256.Sum256(raw)}, nil
}
func (s *ChunkServer) captureFilesLocked() error {
	if _, err := os.Lstat(s.path + ".tmp"); err == nil {
		return fmt.Errorf("%w: unfinished snapshot preserved", ErrConflict)
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	for _, p := range []string{s.path, s.path + ".bak"} {
		snap, err := serveSnapshot(p)
		if err != nil {
			return err
		}
		s.files[p] = snap
	}
	return nil
}
func (s *ChunkServer) checkLocked() error {
	if s.closed || s.persistenceErr != nil || s.lock == nil {
		return errors.Join(ErrObjectUnavailable, s.persistenceErr)
	}
	if err := s.lock.Check(); err != nil {
		return errors.Join(ErrObjectUnavailable, err)
	}
	info, err := os.Lstat(s.dir)
	if err != nil || !sameProcessDirectory(info, s.dirInfo) {
		return ErrObjectUnavailable
	}
	if _, err = os.Lstat(s.path + ".tmp"); err == nil {
		return ErrObjectUnavailable
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	for _, p := range []string{s.path, s.path + ".bak"} {
		now, e := serveSnapshot(p)
		if e != nil {
			return e
		}
		before := s.files[p]
		if (now.info == nil) != (before.info == nil) || now.digest != before.digest {
			return ErrObjectUnavailable
		}
		if now.info != nil && !os.SameFile(now.info, before.info) {
			return ErrObjectUnavailable
		}
	}
	return nil
}
func (s *ChunkServer) saveLocked() error {
	if err := s.checkLocked(); err != nil {
		s.persistenceErr = err
		return err
	}
	if err := validateServeJournal(s.data); err != nil {
		s.persistenceErr = err
		return err
	}
	raw, err := json.Marshal(s.data)
	if err != nil || len(raw) > maxServeJournalBytes/2 {
		s.persistenceErr = ErrLimit
		return ErrLimit
	}
	if err = productstore.Save(s.path, s.data); err == nil {
		err = s.captureFilesLocked()
	}
	if err != nil {
		s.persistenceErr = err
	}
	return err
}

// Get is a bounded, read-only lookup by the original job ID. It cannot acquire a
// writer, approve a request, retry a nonce or change an UNKNOWN outcome.
func (s *ChunkServer) Get(job string) (ServeRecord, bool, error) {
	if s == nil || !validID(job) {
		return ServeRecord{}, false, ErrInvalid
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.checkLocked(); err != nil {
		return ServeRecord{}, false, err
	}
	rec, ok := s.data.Jobs[job]
	return rec, ok, nil
}

// Stop seals future scheduling and waits for this executor's owned writer and
// cancellation watcher. A deadline leaves the active operation owned/tracked;
// no quota is released while Write is still in flight.
func (s *ChunkServer) Stop(ctx context.Context) error {
	if s == nil || ctx == nil {
		return ErrInvalid
	}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	s.data.Stopped = true
	err := s.saveLocked()
	op := s.active
	if op != nil {
		op.cancel()
	}
	s.mu.Unlock()
	if op != nil {
		select {
		case <-op.done:
		case <-ctx.Done():
			return errors.Join(err, ctx.Err())
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return errors.Join(err, s.persistenceErr)
}
func (s *ChunkServer) Close(ctx context.Context) error {
	if s == nil {
		return nil
	}
	if ctx == nil {
		return ErrInvalid
	}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	// Ordinary process shutdown is not the user's durable Stop. Seal only this
	// live session, cancel and join its held writer, then release its owner lock.
	// A new session may admit new jobs; retained originals never resend.
	s.closing = true
	op := s.active
	if op != nil {
		op.cancel()
	}
	s.mu.Unlock()
	if op != nil {
		select {
		case <-op.done:
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return nil
	}
	if s.active != nil {
		return ErrCapacity
	}
	if s.persistenceErr != nil {
		return s.persistenceErr
	}
	if err := s.lock.Close(); err != nil {
		return err
	}
	s.closed = true
	s.closing = false
	return nil
}
