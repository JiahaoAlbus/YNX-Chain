package contribution

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"sync"
	"testing"
	"time"
)

type dispatchRequestAuthority struct {
	mu           sync.Mutex
	public       ed25519.PublicKey
	data         []byte
	blocked      bool
	calls, opens int
	opened       chan struct{}
	received     chan []byte
	peers        []net.Conn
	onOpen       func()
}

func dispatchEvidence(w Work, input []byte) []byte {
	b, _ := json.Marshal(struct {
		Work  Work
		Input []byte
	}{w, input})
	return b
}
func (a *dispatchRequestAuthority) VerifyServeRequest(ctx context.Context, w Work, _ ServeDescriptor, input, evidence []byte) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.calls++
	if err := ctx.Err(); err != nil {
		return err
	}
	if !ed25519.Verify(a.public, dispatchEvidence(w, input), evidence) {
		return ErrDenied
	}
	return nil
}
func (a *dispatchRequestAuthority) OpenApprovedServe(ctx context.Context, w Work, request ServeDescriptor, input, evidence []byte) (ServeWriter, error) {
	if err := a.VerifyServeRequest(ctx, w, request, input, evidence); err != nil {
		return nil, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.opens++
	if a.onOpen != nil {
		a.onOpen()
	}
	server, client := net.Pipe()
	a.peers = append(a.peers, client)
	if a.opened != nil {
		close(a.opened)
		a.opened = nil
	}
	if !a.blocked {
		go func() { raw, _ := io.ReadAll(client); _ = client.Close(); a.received <- raw }()
	}
	return server, nil
}
func (a *dispatchRequestAuthority) close() {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, p := range a.peers {
		_ = p.Close()
	}
}

type dispatchFixture struct {
	d                        *ControlledTaskDispatcher
	fixed                    *historyPublicFixture
	objects                  *ObjectStore
	server                   *ChunkServer
	request                  *dispatchRequestAuthority
	requestKey               ed25519.PrivateKey
	dir, objectDir, serveDir string
	worker                   string
}

func newDispatchFixture(t *testing.T, worker string) *dispatchFixture {
	t.Helper()
	f := &dispatchFixture{fixed: newHistoryPublicFixture(t), dir: objectTestDir(t), objectDir: filepath.Join(objectTestDir(t), "objects"), serveDir: objectTestDir(t), worker: worker}
	for _, dir := range []string{f.dir, f.serveDir} {
		info, err := os.Lstat(dir)
		if err != nil {
			t.Fatal(err)
		}
		t.Logf("PUBLIC isolated fixture directory preflight mode=%04o; requires0700", info.Mode().Perm())
		if err = os.Chmod(dir, 0700); err != nil {
			t.Fatal(err)
		}
	}
	var err error
	pub, key, _ := ed25519.GenerateKey(rand.Reader)
	f.requestKey = key
	f.request = &dispatchRequestAuthority{public: pub, received: make(chan []byte, 8)}
	f.objects, err = OpenControlledObjectStore(f.objectDir, 8<<20)
	if err != nil {
		t.Fatal(err)
	}
	f.server, err = OpenControlledChunkServer(f.serveDir, f.objects, f.request)
	if err != nil {
		t.Fatal(err)
	}
	if worker != "" {
		raw, err := os.ReadFile(worker)
		if err != nil {
			t.Fatal(err)
		}
		pin := sha256.Sum256(raw)
		f.fixed.runner.executor, err = NewPinnedWASMExecutor(worker, hex.EncodeToString(pin[:]))
		if err != nil {
			t.Fatal(err)
		}
	}
	f.d, err = OpenControlledTaskDispatcher(f.dir, f.fixed.runner, f.objects, f.server)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = f.d.Close(context.Background()); f.request.close() })
	return f
}
func (f *dispatchFixture) consent(w Work, nonce string) (Consent, []byte, []byte) {
	c := Consent{Principal: "PUBLIC-person", Job: w.Job, Manifest: Bind(TaskManifestPayload(w)), Limits: w.Limits, ExpiresAt: w.ExpiresAt, Nonce: nonce, Allow: true}
	return c, ed25519.Sign(f.fixed.issuer, TaskManifestPayload(w)), ed25519.Sign(f.fixed.person, ConsentPayload(c))
}
func (f *dispatchFixture) run(w Work, input []byte, nonce string) (TaskRecord, error) {
	c, m, s := f.consent(w, nonce)
	var evidence []byte
	if w.Kind == ServeChunkKind {
		evidence = ed25519.Sign(f.requestKey, dispatchEvidence(w, input))
	}
	return f.d.Run(context.Background(), w, c, m, s, input, evidence)
}
func (f *dispatchFixture) serveWork(t *testing.T, id, object string, length int) (Work, []byte) {
	t.Helper()
	p, err := f.objects.GetPublic(object)
	if err != nil {
		t.Fatal(err)
	}
	d := ServeDescriptor{Version: 1, ObjectID: object, ObjectBinding: p.Binding, Offset: "0", Length: strconv.Itoa(length), BytesPerSecond: "4194304", RequestID: "request-" + id, Requester: "PUBLIC-requester", ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}
	input, _ := json.Marshal(d)
	return Work{id, ServeChunkKind, "PUBLIC-issuer", Bind(input), Limits{"1000", "1048576", "0", strconv.Itoa(length), "5000"}, d.ExpiresAt}, input
}
func (f *dispatchFixture) cold(t *testing.T) {
	t.Helper()
	if err := f.d.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	var err error
	f.fixed.runner, err = NewControlledSandbox(f.fixed.path, f.fixed.authority)
	if err != nil {
		t.Fatal(err)
	}
	if f.worker != "" {
		raw, _ := os.ReadFile(f.worker)
		pin := sha256.Sum256(raw)
		f.fixed.runner.executor, err = NewPinnedWASMExecutor(f.worker, hex.EncodeToString(pin[:]))
		if err != nil {
			t.Fatal(err)
		}
	}
	f.objects, err = OpenControlledObjectStore(f.objectDir, 8<<20)
	if err != nil {
		t.Fatal(err)
	}
	f.server, err = OpenControlledChunkServer(f.serveDir, f.objects, f.request)
	if err != nil {
		t.Fatal(err)
	}
	f.d, err = OpenControlledTaskDispatcher(f.dir, f.fixed.runner, f.objects, f.server)
	if err != nil {
		t.Fatal(err)
	}
}

func TestControlledTaskDispatcherActualStoreServeComputeAndCold(t *testing.T) {
	f := newDispatchFixture(t, buildBoundedComputeWorker(t))
	data := bytes.Repeat([]byte("PUBLIC bytes."), 1000)
	store, input := objectTestWork("PUBLIC-dispatch-store", "PUBLIC-dispatch-object", data)
	stored, err := f.run(store, input, "PRIVATE-CONSENT-STORE")
	if err != nil || stored.State != "LOCAL_STORED_AND_READ_BACK" || stored.Store == nil {
		t.Fatal(stored, err)
	}
	before, _ := os.ReadFile(f.d.path)
	c, _, _ := f.consent(store, "PRIVATE-CONSENT-STORE")
	duplicate, err := f.d.Run(context.Background(), store, c, nil, nil, input, nil)
	after, _ := os.ReadFile(f.d.path)
	if err != nil || !reflect.DeepEqual(stored, duplicate) || !bytes.Equal(before, after) {
		t.Fatal("original query replayed or rewrote", err)
	}
	serve, request := f.serveWork(t, "PUBLIC-dispatch-serve", "PUBLIC-dispatch-object", len(data))
	sent, err := f.run(serve, request, "PRIVATE-CONSENT-SERVE")
	if err != nil || sent.State != "LOCAL_WRITTEN" || sent.Serve == nil || sent.Serve.RemoteAcknowledged {
		t.Fatal(sent, err)
	}
	select {
	case got := <-f.request.received:
		if !bytes.Equal(got, data) {
			t.Fatal("real transport bytes differ")
		}
	case <-time.After(time.Second):
		t.Fatal("real reader never drained")
	}
	computeInput := computeEnvelope(ComputeFNV1a32, data)
	compute := Work{"PUBLIC-dispatch-compute", BoundedComputeKind, "PUBLIC-issuer", Bind(computeInput), Limits{"1000", strconv.Itoa(MaxMemoryBytes), "0", "0", "5000"}, time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}
	calculated, err := f.run(compute, computeInput, "PRIVATE-CONSENT-COMPUTE")
	if err != nil || calculated.State != "LOCAL_COMPUTE_VERIFIED" || calculated.Compute == nil {
		t.Fatal(calculated, err)
	}
	rows, err := f.d.Snapshot()
	if err != nil || len(rows) != 3 {
		t.Fatal(rows, err)
	}
	for _, r := range rows {
		if r.Authority || r.ProductionEnabled || r.Rewards != "NOT_AUTHORIZED" || r.Class != SandboxClass {
			t.Fatal("local task promoted", r)
		}
	}
	raw, _ := os.ReadFile(f.d.path)
	if bytes.Contains(raw, []byte("PRIVATE-CONSENT")) {
		t.Fatal("private consent nonce leaked into public task projection")
	}
	f.cold(t)
	rows, err = f.d.Snapshot()
	if err != nil || len(rows) != 3 || f.fixed.runner.VerifyResourceMeter().VerifiedJobs != 0 || f.fixed.runner.executor.Executions() != 0 {
		t.Fatal("cold metadata restored execution/authority", err)
	}
	old, found, err := f.d.Get(serve.Job)
	if err != nil || !found || old.Serve.ReceiptID != sent.Serve.ReceiptID {
		t.Fatal("original local send identity lost", old, err)
	}
	next, in := objectTestWork("PUBLIC-dispatch-next", "PUBLIC-next-object", []byte("new PUBLIC"))
	if _, err = f.run(next, in, "PRIVATE-CONSENT-STORE"); !errors.Is(err, ErrConflict) {
		t.Fatal("old nonce replayed after close", err)
	}
	if _, err = f.run(next, in, "PRIVATE-CONSENT-NEW"); err != nil {
		t.Fatal("normal close permanently stopped new task", err)
	}
	if err = f.d.Stop(context.Background()); err != nil {
		t.Fatal(err)
	}
	f.cold(t)
	last, in := objectTestWork("PUBLIC-after-stop", "PUBLIC-last-object", []byte("PUBLIC"))
	if _, err = f.run(last, in, "PRIVATE-LAST"); !errors.Is(err, ErrStopped) {
		t.Fatal("explicit persistent stop reopened", err)
	}
}

func TestControlledTaskDispatcherRejectBeforeClaimAndNoProductionFactory(t *testing.T) {
	f := newDispatchFixture(t, "")
	w, input := objectTestWork("PUBLIC-reject", "PUBLIC-object", []byte("PUBLIC"))
	c, m, s := f.consent(w, "PRIVATE-REJECT")
	for _, pair := range [][2][]byte{{[]byte("forged"), s}, {m, []byte("forged")}} {
		if _, err := f.d.Run(context.Background(), w, c, pair[0], pair[1], input, nil); !errors.Is(err, ErrDenied) {
			t.Fatal(err)
		}
	}
	if _, err := os.Lstat(f.d.path); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("bad signature created task claim")
	}
	if rows, _ := f.d.Snapshot(); len(rows) != 0 {
		t.Fatal("bad signature consumed nonce")
	}
	if _, err := f.run(w, input, "PRIVATE-VALID"); err != nil {
		t.Fatal(err)
	}
	sw, si := f.serveWork(t, "PUBLIC-bad-request", "PUBLIC-object", 1)
	sc, sm, ss := f.consent(sw, "PRIVATE-SERVE-BAD")
	before, _ := os.ReadFile(f.d.path)
	if _, err := f.d.Run(context.Background(), sw, sc, sm, ss, si, []byte("forged requester")); !errors.Is(err, ErrDenied) {
		t.Fatal(err)
	}
	after, _ := os.ReadFile(f.d.path)
	if !bytes.Equal(before, after) || f.request.opens != 0 {
		t.Fatal("unauthenticated request consumed claim/writer")
	}
	disabled, err := NewDisabled(filepath.Join(objectTestDir(t), "disabled.json"))
	if err != nil {
		t.Fatal(err)
	}
	defer disabled.Close()
	if _, err = OpenControlledTaskDispatcher(objectTestDir(t), disabled, nil, nil); !errors.Is(err, ErrDenied) {
		t.Fatal("disabled production default became dispatcher", err)
	}
}

func TestControlledTaskDispatcherSharedCapacityStopAndUnknownNoReplay(t *testing.T) {
	f := newDispatchFixture(t, "")
	w, input := objectTestWork("PUBLIC-seed", "PUBLIC-object", []byte("PUBLIC bytes"))
	if _, err := f.run(w, input, "PRIVATE-SEED"); err != nil {
		t.Fatal(err)
	}
	f.request.blocked = true
	opened := make(chan struct{})
	f.request.opened = opened
	sw, si := f.serveWork(t, "PUBLIC-blocked", "PUBLIC-object", 12)
	type result struct {
		r   TaskRecord
		err error
	}
	done := make(chan result, 1)
	go func() { r, err := f.run(sw, si, "PRIVATE-BLOCKED"); done <- result{r, err} }()
	select {
	case <-opened:
	case <-time.After(time.Second):
		t.Fatal("actual owned transport not acquired")
	}
	next, in := objectTestWork("PUBLIC-while-busy", "PUBLIC-other", []byte("PUBLIC"))
	if _, err := f.run(next, in, "PRIVATE-BUSY"); !errors.Is(err, ErrCapacity) {
		t.Fatal("shared admission allowed another task", err)
	}
	stopCtx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err := f.d.Stop(stopCtx); err != nil {
		t.Fatal(err)
	}
	got := <-done
	if got.err == nil || got.r.State != "UNKNOWN" || got.r.Serve == nil || got.r.Serve.RemoteAcknowledged {
		t.Fatal("cancelled send invented completion", got)
	}
	c, m, s := f.consent(sw, "PRIVATE-BLOCKED")
	retained, err := f.d.Run(context.Background(), sw, c, m, s, si, nil)
	if err != nil || retained.State != "UNKNOWN" || f.request.opens != 1 {
		t.Fatal("UNKNOWN replayed", retained, err)
	}
	f.cold(t)
	retained, found, err := f.d.Get(sw.Job)
	if err != nil || !found || retained.State != "UNKNOWN" || f.request.opens != 1 {
		t.Fatal("cold UNKNOWN changed", err)
	}
}

func TestControlledTaskDispatcherForeignBackupAndReplacementPreserved(t *testing.T) {
	f := newDispatchFixture(t, "")
	foreign := []byte("UNRELATED ORIGINAL MATERIAL")
	if err := os.WriteFile(f.d.path+".tmp", foreign, 0600); err != nil {
		t.Fatal(err)
	}
	w, in := objectTestWork("PUBLIC-refused", "PUBLIC-object", []byte("PUBLIC"))
	if _, err := f.run(w, in, "PRIVATE-REFUSED"); err == nil {
		t.Fatal("foreign temp overwritten")
	}
	raw, _ := os.ReadFile(f.d.path + ".tmp")
	if !bytes.Equal(raw, foreign) {
		t.Fatal("foreign material changed")
	}
	// A separate unopened directory with an orphan backup must remain intact.
	dir := objectTestDir(t)
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "tasks.json.bak"), foreign, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := OpenControlledTaskDispatcher(dir, f.fixed.runner, nil, nil); err == nil {
		t.Fatal("orphan backup adopted")
	}
	raw, _ = os.ReadFile(filepath.Join(dir, "tasks.json.bak"))
	if !bytes.Equal(raw, foreign) {
		t.Fatal("orphan backup lost")
	}
}

func TestControlledTaskDispatcherInterruptedClaimOnlyQueriesOriginal(t *testing.T) {
	f := newDispatchFixture(t, "")
	w, input := objectTestWork("PUBLIC-interrupted", "PUBLIC-object", []byte("PUBLIC"))
	c, _, _ := f.consent(w, "PRIVATE-ORIGINAL")
	now := time.Now().UTC().Format(time.RFC3339Nano)
	f.d.mu.Lock()
	f.d.data.Jobs[w.Job] = TaskRecord{Work: w, Manifest: c.Manifest, Consent: Bind(ConsentPayload(c)), State: "STARTED", Class: SandboxClass, Rewards: "NOT_AUTHORIZED", ClaimedAt: now, UpdatedAt: now}
	f.d.data.Nonces[objectNonce(nonceKey(c.Principal, c.Nonce))] = w.Job
	err := f.d.saveLocked()
	f.d.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	f.cold(t)
	before, _ := os.ReadFile(f.d.path)
	row, err := f.d.Run(context.Background(), w, c, nil, nil, input, nil)
	after, _ := os.ReadFile(f.d.path)
	if err != nil || row.State != "UNKNOWN" || row.Failure != "PROCESS_INTERRUPTED" || !bytes.Equal(before, after) || f.fixed.authority.calls != 0 {
		t.Fatal("original claim replayed or reauthorized", row, err)
	}
	if _, err = f.objects.GetPublic("PUBLIC-object"); !errors.Is(err, ErrObjectNotFound) {
		t.Fatal("cold lookup created bytes", err)
	}
}

func TestControlledTaskDispatcherActualWriteWithUncertainJournalPreservesFailure(t *testing.T) {
	f := newDispatchFixture(t, "")
	w, in := objectTestWork("PUBLIC-source", "PUBLIC-object", []byte("PUBLIC"))
	if _, err := f.run(w, in, "PRIVATE-SOURCE"); err != nil {
		t.Fatal(err)
	}
	foreign := []byte("ORIGINAL UNKNOWN TEMP")
	f.request.onOpen = func() {
		if err := os.WriteFile(f.d.path+".tmp", foreign, 0600); err != nil {
			t.Error(err)
		}
	}
	sw, si := f.serveWork(t, "PUBLIC-uncertain", "PUBLIC-object", 6)
	r, err := f.run(sw, si, "PRIVATE-UNCERTAIN")
	if err == nil || r.State != "UNKNOWN" || r.Failure != "PERSISTENCE_FAILED" || r.Serve == nil || r.Serve.State != "LOCAL_WRITTEN" {
		t.Fatal("uncertain durable result falsely succeeded", r, err)
	}
	select {
	case got := <-f.request.received:
		if string(got) != "PUBLIC" {
			t.Fatal(string(got))
		}
	case <-time.After(time.Second):
		t.Fatal("actual peer did not receive bytes")
	}
	if err = f.d.Close(context.Background()); err == nil {
		t.Fatal("ordinary Close hid original persistence failure")
	}
	if !f.d.closed {
		t.Fatal("failed persistence retained drained physical owner")
	}
	raw, _ := os.ReadFile(f.d.path + ".tmp")
	if !bytes.Equal(raw, foreign) {
		t.Fatal("unknown temp removed")
	}
}
