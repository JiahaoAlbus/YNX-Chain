package contribution

// This is a separately named, controlled PUBLIC object store. It is not the
// original Source/NoIO executor and supplies no publisher, consent or rewards
// authority. The host must retain those independent gates before using it.

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/localstore"
	"golang.org/x/crypto/sha3"
)

const StoreChunkKind = "store_chunk"
const PublicObjectClass = "PUBLIC_CONTROLLED_OBJECT"
const MaxObjectStoreDataBytes = 1 << 20
const maxObjectDescriptorBytes = 4*((MaxObjectStoreDataBytes+2)/3) + 512
const maxObjectRecords = 128
const objectReadBuffer = 32 << 10
const objectStoppedMarker = "YNX-NETWORK-PUBLIC-OBJECT-STOPPED/v1\n"

var ErrObjectNotFound = errors.New("NOT_FOUND: managed public object absent")
var ErrObjectUnknown = errors.New("UNKNOWN: original managed claim incomplete; do not replay")
var ErrObjectUnavailable = errors.New("UNAVAILABLE: managed object owner or integrity changed")

type PublicObject struct {
	ObjectID  string  `json:"objectId"`
	Bytes     string  `json:"bytes"`
	Binding   Binding `json:"binding"`
	ReceiptID string  `json:"receiptId"`
	Class     string  `json:"class"`
}
type StoreReadback struct {
	Nonce   string  `json:"nonce"`
	Offset  string  `json:"offset"`
	Length  string  `json:"length"`
	Binding Binding `json:"binding"`
}
type StoreChunkReceipt struct {
	ID        string        `json:"id"`
	Job       string        `json:"job"`
	Object    PublicObject  `json:"object"`
	Input     Binding       `json:"input"`
	Challenge StoreReadback `json:"challenge"`
	// Physical blocks allocated to the object data file, excluding metadata.
	// Store-wide quota also accounts for claim/receipt/lock/directory blocks.
	AllocatedBytes string `json:"allocatedBytes"`
}
type StoreRecord struct {
	Job      string             `json:"job"`
	ObjectID string             `json:"objectId"`
	State    string             `json:"state"`
	Receipt  *StoreChunkReceipt `json:"receipt"`
}
type storeDescriptor struct {
	Version  int    `json:"version"`
	ObjectID string `json:"objectId"`
	Data     string `json:"data"`
}
type storeClaim struct {
	Version     int     `json:"version"`
	Work        Work    `json:"work"`
	NonceDigest string  `json:"nonceDigest"`
	ObjectID    string  `json:"objectId"`
	Binding     Binding `json:"binding"`
	ReceiptID   string  `json:"receiptId"`
}
type storeEntry struct {
	claim      storeClaim
	claimRaw   []byte
	receipt    *StoreChunkReceipt
	receiptRaw []byte
}
type storeOperation struct {
	cancel context.CancelFunc
	done   chan struct{}
}
type ObjectStore struct {
	// IO is serialized, including reservations and complete integrity reads.
	ioMu                     sync.Mutex
	mu                       sync.Mutex
	dir                      string
	info                     os.FileInfo
	root                     *os.Root
	directory                *os.File
	lock                     *localstore.Lock
	quota, unit              uint64
	stopped, closing, closed bool
	active                   *storeOperation
	entries                  map[string]*storeEntry
	objects, nonces          map[string]string
}

func objectKey(job string) string {
	sum := sha256.Sum256([]byte("PUBLIC_OBJECT_JOB/v1\x00" + job))
	return hex.EncodeToString(sum[:])
}
func objectNonce(nonce string) string {
	sum := sha256.Sum256([]byte("PUBLIC_OBJECT_NONCE/v1\x00" + nonce))
	return hex.EncodeToString(sum[:])
}
func objectName(job, suffix string) string { return objectKey(job) + suffix }
func objectHex(s string) bool {
	b, e := hex.DecodeString(s)
	return e == nil && len(b) == 32 && hex.EncodeToString(b) == s
}
func objectExact(raw []byte, out any) error {
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	if d.Decode(out) != nil || d.Decode(new(any)) != io.EOF {
		return ErrInvalid
	}
	canonical, e := json.Marshal(out)
	if e != nil || !bytes.Equal(raw, canonical) {
		return ErrInvalid
	}
	return nil
}

// OpenControlledObjectStore owns only the explicitly selected managed directory.
// An existing nonempty directory is never adopted unless every file belongs to
// this closed format. Unknown files and incomplete claims are preserved.
func OpenControlledObjectStore(managedDir string, quotaBytes uint64) (_ *ObjectStore, err error) {
	if !filepath.IsAbs(managedDir) || filepath.Clean(managedDir) != managedDir || quotaBytes < 64<<10 || quotaBytes > 1<<30 {
		return nil, ErrInvalid
	}
	if e := os.Mkdir(managedDir, 0700); e != nil && !errors.Is(e, os.ErrExist) {
		return nil, e
	}
	physical, e := filepath.EvalSymlinks(managedDir)
	if e != nil || physical != managedDir {
		return nil, ErrObjectUnavailable
	}
	info, e := os.Lstat(managedDir)
	if e != nil || !info.IsDir() || info.Mode().Perm() != 0700 || !objectOwnedDirectory(info) {
		return nil, ErrObjectUnavailable
	}
	root, e := os.OpenRoot(managedDir)
	if e != nil {
		return nil, e
	}
	directory, e := os.Open(managedDir)
	if e != nil {
		root.Close()
		return nil, e
	}
	s := &ObjectStore{dir: managedDir, info: info, root: root, directory: directory, quota: quotaBytes, entries: map[string]*storeEntry{}, objects: map[string]string{}, nonces: map[string]string{}}
	defer func() {
		if err != nil {
			if s.lock != nil {
				s.lock.Close()
			}
			root.Close()
			directory.Close()
		}
	}()
	opened, e := directory.Stat()
	if e != nil || !os.SameFile(info, opened) {
		return nil, ErrObjectUnavailable
	}
	s.unit, e = objectAllocationUnit(directory)
	if e != nil || s.unit < 4096 || s.unit > 1<<20 {
		return nil, ErrObjectUnavailable
	}
	s.lock, e = localstore.Acquire(filepath.Join(managedDir, "owner.lock"))
	if e != nil {
		return nil, e
	}
	if err = s.load(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *ObjectStore) check() error {
	if s == nil || s.closed || s.root == nil || s.directory == nil || s.lock == nil || s.lock.Check() != nil {
		return ErrObjectUnavailable
	}
	info, e := os.Lstat(s.dir)
	opened, e2 := s.directory.Stat()
	if e != nil || e2 != nil || !os.SameFile(s.info, info) || !os.SameFile(s.info, opened) || info.Mode().Perm() != 0700 || !objectOwnedDirectory(info) {
		return ErrObjectUnavailable
	}
	return nil
}
func (s *ObjectStore) openFile(name string) (*os.File, os.FileInfo, error) {
	before, e := s.root.Lstat(name)
	if e != nil {
		return nil, nil, e
	}
	if !objectPrivateFile(before) {
		return nil, nil, ErrObjectUnavailable
	}
	f, e := s.root.OpenFile(name, os.O_RDONLY, 0)
	if e != nil {
		return nil, nil, e
	}
	info, e := f.Stat()
	if e != nil || !os.SameFile(before, info) || !objectPrivateFile(info) {
		f.Close()
		return nil, nil, ErrObjectUnavailable
	}
	return f, info, nil
}
func (s *ObjectStore) readFile(name string, limit int) ([]byte, error) {
	f, info, e := s.openFile(name)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	if info.Size() < 0 || info.Size() > int64(limit) {
		return nil, ErrObjectUnavailable
	}
	raw, e := io.ReadAll(io.LimitReader(f, int64(limit)+1))
	if e != nil || len(raw) > limit {
		return nil, ErrObjectUnavailable
	}
	after, e := s.root.Lstat(name)
	if e != nil || !os.SameFile(info, after) || info.Size() != after.Size() || !info.ModTime().Equal(after.ModTime()) {
		return nil, ErrObjectUnavailable
	}
	return raw, nil
}
func (s *ObjectStore) readFileDuty(ctx context.Context, name string, limit int, budget *ioDuty) (raw []byte, err error) {
	err = budget.run(ctx, func() error { var e error; raw, e = s.readFile(name, limit); return e })
	return
}
func (s *ObjectStore) allocated() (uint64, error) {
	if e := s.check(); e != nil {
		return 0, e
	}
	names, e := s.root.Open(".")
	if e != nil {
		return 0, e
	}
	entries, e := names.ReadDir(maxObjectRecords*3 + 4)
	names.Close()
	if e != nil && e != io.EOF {
		return 0, e
	}
	if len(entries) > maxObjectRecords*3+2 {
		return 0, ErrLimit
	}
	directoryInfo, e := s.directory.Stat()
	if e != nil {
		return 0, e
	}
	total, e := objectAllocated(directoryInfo)
	if e != nil {
		return 0, e
	}
	for _, entry := range entries {
		info, e := s.root.Lstat(entry.Name())
		if e != nil || !objectPrivateFile(info) {
			return 0, ErrObjectUnavailable
		}
		n, e := objectAllocated(info)
		if e != nil || n > s.quota || total > s.quota-n {
			return 0, ErrLimit
		}
		total += n
	}
	return total, nil
}
func (s *ObjectStore) load() error {
	if _, e := s.allocated(); e != nil {
		return e
	}
	d, e := s.root.Open(".")
	if e != nil {
		return e
	}
	names, e := d.Readdirnames(maxObjectRecords*3 + 4)
	d.Close()
	if e != nil && e != io.EOF {
		return e
	}
	files := map[string]bool{}
	for _, name := range names {
		files[name] = true
		if name == "owner.lock" {
			continue
		}
		if name == "stopped" {
			raw, e := s.readFile(name, 128)
			if e != nil || string(raw) != objectStoppedMarker {
				return ErrObjectUnavailable
			}
			s.stopped = true
			continue
		}
		if len(name) < 64 || !objectHex(name[:64]) || (name[64:] != ".claim.json" && name[64:] != ".receipt.json" && name[64:] != ".data") {
			return ErrObjectUnknown
		}
	}
	for name := range files {
		if !strings.HasSuffix(name, ".claim.json") {
			continue
		}
		raw, e := s.readFile(name, 16<<10)
		if e != nil {
			return e
		}
		var c storeClaim
		if objectExact(raw, &c) != nil || c.Version != 1 || !validID(c.Work.Job) || !validID(c.ObjectID) || !validBinding(c.Work.Input) || !validBinding(c.Binding) || !objectHex(c.NonceDigest) || !objectHex(c.ReceiptID) || name != objectName(c.Work.Job, ".claim.json") || c.Work.Kind != StoreChunkKind {
			return ErrObjectUnavailable
		}
		if _, ok := s.entries[c.Work.Job]; ok {
			return ErrObjectUnavailable
		}
		if _, ok := s.objects[c.ObjectID]; ok {
			return ErrObjectUnavailable
		}
		if _, ok := s.nonces[c.NonceDigest]; ok {
			return ErrObjectUnavailable
		}
		s.entries[c.Work.Job] = &storeEntry{claim: c, claimRaw: raw}
		s.objects[c.ObjectID] = c.Work.Job
		s.nonces[c.NonceDigest] = c.Work.Job
	}
	for name := range files {
		if name == "owner.lock" || name == "stopped" || strings.HasSuffix(name, ".claim.json") {
			continue
		}
		key := name[:64]
		found := false
		for job := range s.entries {
			if objectKey(job) == key {
				found = true
				break
			}
		}
		if !found {
			return ErrObjectUnknown
		}
	}
	for job, entry := range s.entries {
		name := objectName(job, ".receipt.json")
		if !files[name] {
			continue
		}
		raw, e := s.readFile(name, 16<<10)
		if e != nil {
			return e
		}
		var receipt StoreChunkReceipt
		if objectExact(raw, &receipt) != nil || s.validateReceipt(entry.claim, receipt) != nil {
			return ErrObjectUnavailable
		}
		entry.receipt = &receipt
		entry.receiptRaw = raw
		if e = s.verifyEntry(context.Background(), entry, nil); e != nil {
			return e
		}
	}
	return s.check()
}

func decodeStoreInput(raw []byte) (storeDescriptor, []byte, error) {
	var descriptor storeDescriptor
	if len(raw) == 0 || len(raw) > maxObjectDescriptorBytes || objectExact(raw, &descriptor) != nil || descriptor.Version != 1 || !validID(descriptor.ObjectID) {
		return descriptor, nil, ErrInvalid
	}
	data, e := base64.StdEncoding.Strict().DecodeString(descriptor.Data)
	if e != nil || len(data) == 0 || len(data) > MaxObjectStoreDataBytes || base64.StdEncoding.EncodeToString(data) != descriptor.Data {
		return descriptor, nil, ErrInvalid
	}
	return descriptor, data, nil
}
func (s *ObjectStore) reservation(n uint64) uint64 { return (n+s.unit-1)/s.unit*s.unit + 8*s.unit }
func (s *ObjectStore) validateReceipt(c storeClaim, r StoreChunkReceipt) error {
	if r.ID != c.ReceiptID || r.Job != c.Work.Job || r.Input != c.Work.Input || r.Object != (PublicObject{c.ObjectID, c.Binding.Bytes, c.Binding, c.ReceiptID, PublicObjectClass}) || !objectHex(r.Challenge.Nonce) {
		return ErrInvalid
	}
	n, e := strictUint(c.Binding.Bytes)
	offset, e1 := strictUint(r.Challenge.Offset)
	length, e2 := strictUint(r.Challenge.Length)
	allocated, e3 := strictUint(r.AllocatedBytes)
	if e != nil || e1 != nil || e2 != nil || e3 != nil || n == 0 || n > MaxObjectStoreDataBytes || length == 0 || length > 64 || offset > n || length > n-offset || allocated == 0 || !validBinding(r.Challenge.Binding) {
		return ErrInvalid
	}
	return nil
}

// Put durably consumes the exact job/nonce/object claim before its first data
// write. A duplicate, partial failure or cold UNKNOWN can only be queried; this
// method never silently resumes or produces a second receipt.
func (s *ObjectStore) Put(ctx context.Context, work Work, nonce string, canonicalInput []byte) (receipt StoreChunkReceipt, err error) {
	if s == nil || ctx == nil {
		return receipt, ErrInvalid
	}
	if work.Kind != StoreChunkKind || !validID(work.Job) || !validID(work.Issuer) || !validID(nonce) || !boundedMetadata(work) {
		return receipt, ErrInvalid
	}
	cpu, e1 := strictUint(work.Limits.CPUMilli)
	memory, e2 := strictUint(work.Limits.MemoryBytes)
	storage, e3 := strictUint(work.Limits.StorageBytes)
	duration, e4 := strictUint(work.Limits.DurationMillis)
	if e1 != nil || e2 != nil || e3 != nil || e4 != nil || cpu < 1 || cpu > 1000 || memory < 128<<10 || memory > MaxMemoryBytes || duration < 1 || duration > MaxDurationMillis || work.Limits.EgressBytes != "0" {
		return receipt, ErrLimit
	}
	budget, e := newIODuty(cpu)
	if e != nil {
		return receipt, e
	}
	expiry, e := liveExpiry(work.ExpiresAt, time.Now())
	if e != nil {
		return receipt, e
	}
	deadline := time.Now().Add(time.Duration(duration) * time.Millisecond)
	if expiry.Before(deadline) {
		deadline = expiry
	}
	opCtx, cancel := context.WithDeadline(ctx, deadline)
	defer cancel()
	s.ioMu.Lock()
	defer s.ioMu.Unlock()
	s.mu.Lock()
	if s.closed || s.closing {
		s.mu.Unlock()
		return receipt, ErrObjectUnavailable
	}
	if s.stopped {
		s.mu.Unlock()
		return receipt, ErrStopped
	}
	op := &storeOperation{cancel: cancel, done: make(chan struct{})}
	s.active = op
	s.mu.Unlock()
	defer func() { s.mu.Lock(); s.active = nil; close(op.done); s.mu.Unlock() }()
	if e = s.check(); e != nil {
		return receipt, e
	}
	if e = opCtx.Err(); e != nil {
		return receipt, e
	}
	var descriptor storeDescriptor
	var data []byte
	if e = budget.run(opCtx, func() error { var err error; descriptor, data, err = decodeStoreInput(canonicalInput); return err }); e != nil {
		return receipt, e
	}
	if memory < uint64(4*len(canonicalInput)+len(data)+(128<<10)) {
		return receipt, ErrLimit
	}
	inputBinding, e := budget.bind(opCtx, canonicalInput)
	if e != nil {
		return receipt, e
	}
	if inputBinding != work.Input {
		return receipt, ErrInvalid
	}
	dataBinding, e := budget.bind(opCtx, data)
	if e != nil {
		return receipt, e
	}
	if _, ok := s.entries[work.Job]; ok {
		return receipt, ErrConflict
	}
	if _, ok := s.objects[descriptor.ObjectID]; ok {
		return receipt, ErrConflict
	}
	nonceDigest := objectNonce(nonce)
	if _, ok := s.nonces[nonceDigest]; ok {
		return receipt, ErrConflict
	}
	if len(s.entries) >= maxObjectRecords {
		return receipt, ErrCapacity
	}
	used, e := s.allocated()
	if e != nil {
		return receipt, e
	}
	reserve := s.reservation(uint64(len(data)))
	if reserve > storage || reserve > s.quota || used > s.quota-reserve {
		return receipt, ErrLimit
	}
	random := make([]byte, 32)
	if _, e = rand.Read(random); e != nil {
		return receipt, e
	}
	c := storeClaim{1, work, nonceDigest, descriptor.ObjectID, dataBinding, hex.EncodeToString(random)}
	raw, _ := json.Marshal(c)
	// Preserve the claim in memory even if fsync returns an uncertain outcome.
	entry := &storeEntry{claim: c, claimRaw: raw}
	s.entries[work.Job] = entry
	s.objects[c.ObjectID] = work.Job
	s.nonces[nonceDigest] = work.Job
	// Once creation begins, finish this small original claim even if the
	// operation is cancelled; data remains forbidden until its durable success.
	if e = budget.run(opCtx, func() error {
		return s.writeExclusive(context.WithoutCancel(opCtx), objectName(work.Job, ".claim.json"), raw, nil)
	}); e != nil {
		return receipt, fmt.Errorf("%w: claim durable outcome: %v", ErrObjectUnknown, e)
	}
	if e = s.writeExclusive(opCtx, objectName(work.Job, ".data"), data, budget); e != nil {
		return receipt, fmt.Errorf("%w: data durable outcome: %v", ErrObjectUnknown, e)
	}
	// Independent complete disk readback precedes the random challenge/receipt.
	if _, e = s.readObject(opCtx, entry, 0, 0, budget); e != nil {
		return receipt, fmt.Errorf("%w: readback: %v", ErrObjectUnknown, e)
	}
	length := uint64(len(data))
	if length > 64 {
		length = 64
	}
	offset, e := rand.Int(rand.Reader, new(big.Int).SetUint64(uint64(len(data))-length+1))
	if e != nil {
		return receipt, ErrObjectUnknown
	}
	sample, e := s.readObject(opCtx, entry, offset.Uint64(), length, budget)
	if e != nil {
		return receipt, ErrObjectUnknown
	}
	if _, e = rand.Read(random); e != nil {
		return receipt, ErrObjectUnknown
	}
	challenge := StoreReadback{hex.EncodeToString(random), strconv.FormatUint(offset.Uint64(), 10), strconv.FormatUint(length, 10), Bind(append(append([]byte{}, random...), sample...))}
	dataInfo, e := s.root.Lstat(objectName(work.Job, ".data"))
	if e != nil {
		return receipt, ErrObjectUnknown
	}
	actual, e := objectAllocated(dataInfo)
	if e != nil {
		return receipt, ErrObjectUnknown
	}
	receipt = StoreChunkReceipt{c.ReceiptID, work.Job, PublicObject{c.ObjectID, c.Binding.Bytes, c.Binding, c.ReceiptID, PublicObjectClass}, work.Input, challenge, strconv.FormatUint(actual, 10)}
	receiptRaw, _ := json.Marshal(receipt)
	if e = s.writeExclusive(opCtx, objectName(work.Job, ".receipt.json"), receiptRaw, budget); e != nil {
		return StoreChunkReceipt{}, fmt.Errorf("%w: receipt durable outcome: %v", ErrObjectUnknown, e)
	}
	if e = opCtx.Err(); e != nil {
		return StoreChunkReceipt{}, fmt.Errorf("%w: %v", ErrObjectUnknown, e)
	}
	entry.receipt = &receipt
	entry.receiptRaw = receiptRaw
	if e = s.verifyEntry(opCtx, entry, budget); e != nil {
		entry.receipt = nil
		entry.receiptRaw = nil
		return StoreChunkReceipt{}, fmt.Errorf("%w: final receipt check: %v", ErrObjectUnknown, e)
	}
	return receipt, nil
}

func (s *ObjectStore) writeExclusive(ctx context.Context, name string, raw []byte, budget *ioDuty) error {
	if e := ctx.Err(); e != nil {
		return e
	}
	if e := s.check(); e != nil {
		return e
	}
	f, e := s.root.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if e != nil {
		return e
	}
	defer f.Close()
	for offset := 0; offset < len(raw); {
		if e = ctx.Err(); e != nil {
			return e
		}
		end := offset + objectReadBuffer
		if end > len(raw) {
			end = len(raw)
		}
		want := end - offset
		var n int
		e = budget.run(ctx, func() error { var e error; n, e = f.Write(raw[offset:end]); return e })
		offset += n
		if e != nil {
			return e
		}
		if n != want {
			return io.ErrShortWrite
		}
	}
	return budget.run(ctx, func() error {
		if e = f.Sync(); e != nil {
			return e
		}
		if e = f.Close(); e != nil {
			return e
		}
		if e = s.directory.Sync(); e != nil {
			return e
		}
		_, e = s.allocated()
		return e
	})
}

// A fixed 32KiB buffer hashes the complete object; only a bounded requested
// range is retained. File identity, allocation and both bindings are checked.
func (s *ObjectStore) readObject(ctx context.Context, entry *storeEntry, offset, max uint64, budget *ioDuty) ([]byte, error) {
	if e := ctx.Err(); e != nil {
		return nil, e
	}
	if e := s.check(); e != nil {
		return nil, e
	}
	size, e := strictUint(entry.claim.Binding.Bytes)
	if e != nil || size == 0 || size > MaxObjectStoreDataBytes || offset > size || max > 64<<10 {
		return nil, ErrInvalid
	}
	length := max
	if length > size-offset {
		length = size - offset
	}
	out := make([]byte, int(length))
	f, info, e := s.openFile(objectName(entry.claim.Work.Job, ".data"))
	if e != nil {
		return nil, e
	}
	defer f.Close()
	if info.Size() != int64(size) {
		return nil, ErrObjectUnavailable
	}
	a, b := sha3.New512(), sha512.New()
	buffer := make([]byte, objectReadBuffer)
	var read uint64
	for {
		if e = ctx.Err(); e != nil {
			return nil, e
		}
		var n int
		var readErr error
		phaseErr := budget.run(ctx, func() error {
			n, readErr = f.Read(buffer)
			if n > 0 {
				if uint64(n) > size-read {
					return ErrObjectUnavailable
				}
				a.Write(buffer[:n])
				b.Write(buffer[:n])
				lo, hi := read, read+uint64(n)
				if lo < offset {
					lo = offset
				}
				if hi > offset+length {
					hi = offset + length
				}
				if hi > lo {
					copy(out[lo-offset:hi-offset], buffer[lo-read:hi-read])
				}
				read += uint64(n)
			}
			return nil
		})
		if phaseErr != nil {
			return nil, phaseErr
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return nil, readErr
		}
	}
	after, e := f.Stat()
	named, e2 := s.root.Lstat(objectName(entry.claim.Work.Job, ".data"))
	binding := Binding{strconv.FormatUint(read, 10), hex.EncodeToString(a.Sum(nil)), hex.EncodeToString(b.Sum(nil))}
	if e != nil || e2 != nil || !os.SameFile(info, after) || !os.SameFile(info, named) || !objectPrivateFile(named) || !info.ModTime().Equal(after.ModTime()) || !info.ModTime().Equal(named.ModTime()) || binding != entry.claim.Binding {
		return nil, ErrObjectUnavailable
	}
	return out, s.check()
}
func (s *ObjectStore) verifyEntry(ctx context.Context, entry *storeEntry, budget *ioDuty) error {
	claim, e := s.readFileDuty(ctx, objectName(entry.claim.Work.Job, ".claim.json"), 16<<10, budget)
	if e != nil {
		return e
	}
	if !bytes.Equal(claim, entry.claimRaw) {
		return ErrObjectUnavailable
	}
	if entry.receipt == nil {
		return ErrObjectUnknown
	}
	raw, e := s.readFileDuty(ctx, objectName(entry.claim.Work.Job, ".receipt.json"), 16<<10, budget)
	if e != nil {
		return e
	}
	if !bytes.Equal(raw, entry.receiptRaw) || s.validateReceipt(entry.claim, *entry.receipt) != nil {
		return ErrObjectUnavailable
	}
	offset, _ := strictUint(entry.receipt.Challenge.Offset)
	length, _ := strictUint(entry.receipt.Challenge.Length)
	sample, e := s.readObject(ctx, entry, offset, length, budget)
	if e != nil {
		return e
	}
	nonce, _ := hex.DecodeString(entry.receipt.Challenge.Nonce)
	if Bind(append(nonce, sample...)) != entry.receipt.Challenge.Binding {
		return ErrObjectUnavailable
	}
	return nil
}
func (s *ObjectStore) GetPublic(objectID string) (PublicObject, error) {
	return s.getPublicDuty(context.Background(), objectID, nil)
}
func (s *ObjectStore) getPublicDuty(ctx context.Context, objectID string, budget *ioDuty) (PublicObject, error) {
	if s == nil || !validID(objectID) {
		return PublicObject{}, ErrInvalid
	}
	s.ioMu.Lock()
	defer s.ioMu.Unlock()
	if e := s.check(); e != nil {
		return PublicObject{}, e
	}
	job, ok := s.objects[objectID]
	if !ok {
		return PublicObject{}, ErrObjectNotFound
	}
	entry := s.entries[job]
	if e := s.verifyEntry(ctx, entry, budget); e != nil {
		return PublicObject{}, e
	}
	return entry.receipt.Object, nil
}
func (s *ObjectStore) ReadRange(ctx context.Context, objectID string, offset, max uint64) ([]byte, error) {
	return s.readRangeDuty(ctx, objectID, offset, max, nil)
}
func (s *ObjectStore) readRangeDuty(ctx context.Context, objectID string, offset, max uint64, budget *ioDuty) ([]byte, error) {
	if s == nil || ctx == nil || !validID(objectID) || max == 0 || max > 64<<10 {
		return nil, ErrInvalid
	}
	s.ioMu.Lock()
	defer s.ioMu.Unlock()
	if e := s.check(); e != nil {
		return nil, e
	}
	job, ok := s.objects[objectID]
	if !ok {
		return nil, ErrObjectNotFound
	}
	entry := s.entries[job]
	if e := s.verifyEntry(ctx, entry, budget); e != nil {
		return nil, e
	}
	return s.readObject(ctx, entry, offset, max, budget)
}
func (s *ObjectStore) Record(job string) (StoreRecord, error) {
	if s == nil || !validID(job) {
		return StoreRecord{}, ErrInvalid
	}
	s.ioMu.Lock()
	defer s.ioMu.Unlock()
	if e := s.check(); e != nil {
		return StoreRecord{}, e
	}
	entry, ok := s.entries[job]
	if !ok {
		return StoreRecord{}, ErrObjectNotFound
	}
	out := StoreRecord{Job: job, ObjectID: entry.claim.ObjectID, State: "unknown"}
	if entry.receipt != nil {
		if e := s.verifyEntry(context.Background(), entry, nil); e != nil {
			return out, e
		}
		copy := *entry.receipt
		out.State = "stored"
		out.Receipt = &copy
	}
	return out, nil
}
func (s *ObjectStore) Wait(ctx context.Context) error {
	if s == nil || ctx == nil {
		return ErrInvalid
	}
	s.mu.Lock()
	op := s.active
	s.mu.Unlock()
	if op == nil {
		return nil
	}
	select {
	case <-op.done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
func (s *ObjectStore) Stop(ctx context.Context) error {
	if s == nil || ctx == nil {
		return ErrInvalid
	}
	s.mu.Lock()
	if s.closed || s.closing {
		s.mu.Unlock()
		return ErrObjectUnavailable
	}
	s.stopped = true
	if s.active != nil {
		s.active.cancel()
	}
	s.mu.Unlock()
	if e := s.Wait(ctx); e != nil {
		return e
	}
	s.ioMu.Lock()
	defer s.ioMu.Unlock()
	if e := s.check(); e != nil {
		return e
	}
	if raw, e := s.readFile("stopped", 128); e == nil {
		if string(raw) != objectStoppedMarker {
			return ErrObjectUnavailable
		}
		return nil
	} else if !errors.Is(e, os.ErrNotExist) {
		return e
	}
	return s.writeExclusive(ctx, "stopped", []byte(objectStoppedMarker), nil)
}
func (s *ObjectStore) Close() error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	// A normal owner shutdown cancels and joins its own operation. It does
	// not manufacture the user's persistent Stop decision. A subsequent
	// controlled owner may accept a NEW job, while original claims/nonces
	// and any cold UNKNOWN records continue to forbid replay.
	s.closing = true
	if s.active != nil {
		s.active.cancel()
	}
	s.mu.Unlock()
	err := s.Wait(context.Background())
	s.ioMu.Lock()
	defer s.ioMu.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return err
	}
	s.closed = true
	return errors.Join(err, s.lock.Close(), s.root.Close(), s.directory.Close())
}
