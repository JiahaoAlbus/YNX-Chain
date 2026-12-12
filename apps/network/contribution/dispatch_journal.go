package contribution

import (
	"context"
	"crypto/sha256"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/localstore"
	"github.com/JiahaoAlbus/YNX-Chain/internal/productstore"
)

type dispatchOperation struct {
	cancel context.CancelFunc
	done   chan struct{}
}
type dispatchJournal struct {
	Version int                   `json:"version"`
	Stopped bool                  `json:"stopped"`
	Jobs    map[string]TaskRecord `json:"jobs"`
	Nonces  map[string]string     `json:"nonces"`
}
type dispatchPin struct {
	info   os.FileInfo
	digest [32]byte
}

type ControlledTaskDispatcher struct {
	mu              sync.Mutex
	fixed           *Runner
	objects         *ObjectStore
	server          *ChunkServer
	dir, path       string
	dirInfo         os.FileInfo
	pin             dispatchPin
	backup          dispatchPin
	lock            *localstore.Lock
	data            dispatchJournal
	active          *dispatchOperation
	closing, closed bool
	persistenceErr  error
}

// The existing controlled Runner supplies the one real manifest/consent
// verifier. A production OriginalSource runner is deliberately incompatible.
// No task is scheduled, no old consent is revived, and no Source is created.
func OpenControlledTaskDispatcher(dir string, fixed *Runner, objects *ObjectStore, server *ChunkServer) (*ControlledTaskDispatcher, error) {
	if fixed == nil || !filepath.IsAbs(dir) || filepath.Clean(dir) != dir {
		return nil, ErrDenied
	}
	fixed.mu.Lock()
	ready := fixed.sandbox && fixed.authorizer != nil && fixed.original == nil && !fixed.closed
	fixed.mu.Unlock()
	if !ready {
		return nil, ErrDenied
	}
	canonical, err := filepath.EvalSymlinks(dir)
	if err != nil || canonical != dir {
		return nil, ErrInvalid
	}
	info, err := os.Lstat(dir)
	if err != nil || !info.IsDir() || info.Mode().Perm() != 0700 || !processCurrentOwner(info) {
		return nil, ErrInvalid
	}
	if server != nil && (objects == nil || server.store != objects) {
		return nil, ErrInvalid
	}
	if filepath.Dir(fixed.path) == dir || objects != nil && objects.dir == dir || server != nil && server.dir == dir {
		return nil, ErrInvalid
	}
	path := filepath.Join(dir, "tasks.json")
	lock, err := localstore.Acquire(path + ".owner.lock")
	if err != nil {
		return nil, err
	}
	d := &ControlledTaskDispatcher{fixed: fixed, objects: objects, server: server, dir: dir, path: path, dirInfo: info, lock: lock, data: dispatchJournal{Version: 1, Jobs: map[string]TaskRecord{}, Nonces: map[string]string{}}}
	ok := false
	defer func() {
		if !ok {
			_ = lock.Close()
		}
	}()
	d.pin, err = readDispatchPin(path)
	if err != nil {
		return nil, err
	}
	d.backup, err = readDispatchPin(path + ".bak")
	if err != nil {
		return nil, err
	}
	legacy, err := productstore.Load(path, &d.data)
	if err != nil || legacy {
		return nil, errors.Join(ErrInvalid, err)
	}
	if err = validateDispatchJournal(d.data); err != nil {
		return nil, err
	}
	if d.backup.info != nil {
		if d.pin.info == nil {
			return nil, ErrInvalid
		}
		var backup dispatchJournal
		legacy, e := productstore.Load(path+".bak", &backup)
		if e != nil || legacy || validateDispatchJournal(backup) != nil {
			return nil, ErrInvalid
		}
		if backup.Stopped && !d.data.Stopped {
			return nil, ErrInvalid
		}
		for nonce, id := range backup.Nonces {
			if d.data.Nonces[nonce] != id {
				return nil, ErrInvalid
			}
		}
		for id, previous := range backup.Jobs {
			current, ok := d.data.Jobs[id]
			if !ok || previous.Work != current.Work || previous.Manifest != current.Manifest || previous.Consent != current.Consent || previous.ClaimedAt != current.ClaimedAt || previous.State != "STARTED" && !sameTaskRecord(previous, current) {
				return nil, ErrInvalid
			}
		}
	}
	if err = d.checkLocked(); err != nil {
		return nil, err
	}
	changed := false
	for job, row := range d.data.Jobs {
		if row.State == "STARTED" {
			row.State = "UNKNOWN"
			row.Failure = "PROCESS_INTERRUPTED"
			row.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
			d.data.Jobs[job] = row
			changed = true
		}
	}
	if changed {
		if err = d.saveLocked(); err != nil {
			return nil, err
		}
	}
	ok = true
	return d, nil
}

func readDispatchPin(path string) (dispatchPin, error) {
	var pin dispatchPin
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return pin, nil
	}
	if err != nil {
		return pin, err
	}
	if !objectPrivateFile(info) || info.Size() > 2<<20 {
		return pin, ErrInvalid
	}
	f, err := os.Open(path)
	if err != nil {
		return pin, err
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return pin, ErrInvalid
	}
	raw := make([]byte, info.Size())
	if _, err = f.ReadAt(raw, 0); err != nil {
		return pin, err
	}
	after, err := os.Lstat(path)
	if err != nil || !os.SameFile(info, after) || info.Size() != after.Size() || !info.ModTime().Equal(after.ModTime()) {
		return pin, ErrInvalid
	}
	return dispatchPin{info, sha256.Sum256(raw)}, nil
}
func (d *ControlledTaskDispatcher) checkLocked() error {
	if d.closed || d.persistenceErr != nil || d.lock == nil || d.lock.Check() != nil {
		return ErrHistoryUnavailable
	}
	info, err := os.Lstat(d.dir)
	if err != nil || !os.SameFile(info, d.dirInfo) || info.Mode().Perm() != 0700 || !processCurrentOwner(info) {
		return ErrHistoryUnavailable
	}
	current, err := readDispatchPin(d.path)
	if err != nil {
		return err
	}
	if (d.pin.info == nil) != (current.info == nil) || d.pin.info != nil && (!os.SameFile(d.pin.info, current.info) || d.pin.digest != current.digest) {
		return ErrHistoryUnavailable
	}
	backup, err := readDispatchPin(d.path + ".bak")
	if err != nil {
		return err
	}
	if (d.backup.info == nil) != (backup.info == nil) || d.backup.info != nil && (!os.SameFile(d.backup.info, backup.info) || d.backup.digest != backup.digest) {
		return ErrHistoryUnavailable
	}
	entries, err := os.ReadDir(d.dir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		switch entry.Name() {
		case "tasks.json", "tasks.json.bak", "tasks.json.owner.lock":
		default:
			return ErrHistoryUnavailable
		}
	}
	return nil
}
func (d *ControlledTaskDispatcher) saveLocked() error {
	if err := d.checkLocked(); err != nil {
		d.persistenceErr = err
		return err
	}
	if err := productstore.Save(d.path, d.data); err != nil {
		d.persistenceErr = err
		return err
	}
	var err error
	d.pin, err = readDispatchPin(d.path)
	if err == nil {
		d.backup, err = readDispatchPin(d.path + ".bak")
	}
	if err != nil {
		d.persistenceErr = err
	}
	return err
}

func validateDispatchJournal(j dispatchJournal) error {
	if j.Version != 1 || j.Jobs == nil || j.Nonces == nil || len(j.Jobs) > maxObjectRecords || len(j.Jobs) != len(j.Nonces) {
		return ErrInvalid
	}
	seen := map[string]bool{}
	for nonce, id := range j.Nonces {
		if !objectHex(nonce) || seen[id] {
			return ErrInvalid
		}
		seen[id] = true
	}
	for job, r := range j.Jobs {
		if !validID(job) || job != r.Work.Job || !seen[job] || !boundedMetadata(r.Work) || !validBinding(r.Work.Input) || r.Manifest != Bind(TaskManifestPayload(r.Work)) || !validBinding(r.Consent) || r.Class != SandboxClass || r.Authority || r.ProductionEnabled || r.Rewards != "NOT_AUTHORIZED" {
			return ErrInvalid
		}
		switch r.Work.Kind {
		case "verify_chunk", PublicBlockHistogramKind, BoundedComputeKind, StoreChunkKind, ServeChunkKind:
		default:
			return ErrInvalid
		}
		before, e1 := time.Parse(time.RFC3339Nano, r.ClaimedAt)
		after, e2 := time.Parse(time.RFC3339Nano, r.UpdatedAt)
		if e1 != nil || e2 != nil || after.Before(before) {
			return ErrInvalid
		}
		switch r.State {
		case "STARTED":
			if r.Compute != nil || r.Store != nil || r.Serve != nil || r.Failure != "" {
				return ErrInvalid
			}
		case "LOCAL_COMPUTE_VERIFIED":
			if r.Compute == nil || r.Store != nil || r.Serve != nil || r.Compute.Job != job || r.Compute.Class != SandboxClass || !validResultForWork(r.Work, r.Compute.Result) || r.Failure != "" {
				return ErrInvalid
			}
		case "LOCAL_STORED_AND_READ_BACK":
			if r.Work.Kind != StoreChunkKind || r.Store == nil || r.Compute != nil || r.Serve != nil || r.Store.Job != job || r.Store.Input != r.Work.Input || r.Store.Object.Class != PublicObjectClass || r.Failure != "" {
				return ErrInvalid
			}
		case "LOCAL_WRITTEN":
			if r.Work.Kind != ServeChunkKind || r.Serve == nil || r.Compute != nil || r.Store != nil || r.Serve.Work != r.Work || r.Serve.State != "LOCAL_WRITTEN" || r.Serve.Authority || r.Serve.RemoteAcknowledged || r.Failure != "" {
				return ErrInvalid
			}
		case "UNKNOWN":
			switch r.Failure {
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

// Snapshot is historical local DATA. It neither counts economic contribution
// nor restores execution, transport, signature or user-consent capabilities.
func (d *ControlledTaskDispatcher) Snapshot() (out []TaskRecord, err error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if err = d.checkLocked(); err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(d.data.Jobs))
	for id := range d.data.Jobs {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	out = make([]TaskRecord, 0, len(ids))
	for _, id := range ids {
		out = append(out, cloneTaskRecord(d.data.Jobs[id]))
	}
	return out, nil
}
func (d *ControlledTaskDispatcher) Get(job string) (TaskRecord, bool, error) {
	if !validID(job) {
		return TaskRecord{}, false, ErrInvalid
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if err := d.checkLocked(); err != nil {
		return TaskRecord{}, false, err
	}
	r, ok := d.data.Jobs[job]
	return cloneTaskRecord(r), ok, nil
}
func (d *ControlledTaskDispatcher) Wait(ctx context.Context) error {
	if ctx == nil {
		return ErrInvalid
	}
	d.mu.Lock()
	op := d.active
	d.mu.Unlock()
	if op == nil {
		return nil
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-op.done:
		return nil
	}
}
func (d *ControlledTaskDispatcher) Stop(ctx context.Context) error {
	if ctx == nil {
		return ErrInvalid
	}
	d.mu.Lock()
	d.data.Stopped = true
	err := d.saveLocked()
	op := d.active
	if op != nil {
		op.cancel()
	}
	d.mu.Unlock()
	if waitErr := d.Wait(ctx); waitErr != nil {
		return errors.Join(err, waitErr)
	}
	err = errors.Join(err, d.fixed.StopContribution(ctx))
	if d.server != nil {
		err = errors.Join(err, d.server.Stop(ctx))
	}
	if d.objects != nil {
		err = errors.Join(err, d.objects.Stop(ctx))
	}
	return err
}
func (d *ControlledTaskDispatcher) Close(ctx context.Context) error {
	if ctx == nil {
		return ErrInvalid
	}
	d.mu.Lock()
	if d.closed {
		d.mu.Unlock()
		return nil
	}
	d.closing = true
	if d.active != nil {
		d.active.cancel()
	}
	d.mu.Unlock()
	if err := d.Wait(ctx); err != nil {
		return err
	}
	// Ordinary close does not write the persistent user Stop bit.
	err := d.fixed.Close()
	if d.server != nil {
		err = errors.Join(err, d.server.Close(ctx))
	}
	if d.objects != nil {
		err = errors.Join(err, d.objects.Close())
	}
	if err != nil {
		return err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	err = d.lock.Close()
	if err == nil {
		d.closed = true
	}
	return errors.Join(err, d.persistenceErr)
}
