package main_test

// These tests use temporary library signatures and actual connected net.Pipe
// writers in an isolated controlled sandbox. They are not production request
// admission, public delivery, Source/Root qualification or service rewards.
import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha512"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	c "github.com/JiahaoAlbus/YNX-Chain/apps/network/contribution"
	"github.com/JiahaoAlbus/YNX-Chain/internal/productstore"
)

func TestP0910ServeChunkCPUDutyActualReadWriteAndSignedLimits(t *testing.T) {
	for _, cpu := range []string{"1000", "100"} {
		t.Run(cpu, func(t *testing.T) {
			f := newServeFixture(t, bytes.Repeat([]byte("PUBLIC CPU-bounded original object"), 8000))
			sender, receiver := net.Pipe()
			got := serveReceive(t, receiver)
			f.auth.open = func(context.Context) (c.ServeWriter, error) { return &serveShortWriter{Conn: sender, max: 4096}, nil }
			w, d, _, _ := f.request("cpu-job-"+cpu, "cpu-nonce-"+cpu, 13, 32<<10)
			w.Limits.CPUMilli = cpu
			w.Limits.DurationMillis = "5000"
			w, input, sig := f.bind(w, d)
			var before, after syscall.Rusage
			_ = syscall.Getrusage(syscall.RUSAGE_SELF, &before)
			start := time.Now()
			record, err := f.server.Serve(context.Background(), w, input, sig)
			elapsed := time.Since(start)
			_ = syscall.Getrusage(syscall.RUSAGE_SELF, &after)
			if err != nil || record.State != "LOCAL_WRITTEN" || record.Usage.BytesWritten != strconv.Itoa(32<<10) || !bytes.Equal(serveReadResult(t, got), f.data[13:13+(32<<10)]) {
				t.Fatal(record, err)
			}
			assertServeNoAuthority(t, record)
			t.Logf("PUBLIC signed cpuMilli=%s actual bounded read+shortWrites wall=%v processCPU=%v; cooperative process sampling, not hard quota", cpu, elapsed, time.Duration(after.Utime.Nano()+after.Stime.Nano()-before.Utime.Nano()-before.Stime.Nano()))
			beforeOpen := f.auth.opens.Load()
			same, err := f.server.Serve(context.Background(), w, input, sig)
			if err != nil || !reflect.DeepEqual(record, same) || f.auth.opens.Load() != beforeOpen {
				t.Fatal("CPU change replayed original", err)
			}
		})
	}
}

func TestP0910ServeChunkCPUDutyPreclaimDeadlineAndStop(t *testing.T) {
	for _, mode := range []string{"deadline", "stop"} {
		t.Run(mode, func(t *testing.T) {
			f := newServeFixture(t, bytes.Repeat([]byte("PUBLIC real full object hash"), 32000))
			w, d, _, _ := f.request("cpu-preflight-"+mode, "cpu-preflight-nonce-"+mode, 0, 64)
			w.Limits.CPUMilli = "1"
			w.Limits.DurationMillis = "5000"
			w, input, sig := f.bind(w, d)
			if mode == "deadline" {
				ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
				defer cancel()
				rec, err := f.server.Serve(ctx, w, input, sig)
				if !errors.Is(err, context.DeadlineExceeded) || rec.State == "LOCAL_WRITTEN" {
					t.Fatal("expired CPU read returned completion", rec, err)
				}
			} else {
				done := make(chan error, 1)
				go func() { _, err := f.server.Serve(context.Background(), w, input, sig); done <- err }()
				// Wait only to exercise cancellation during the real full-hash debt;
				// this is test scheduling, never a quota implementation.
				time.Sleep(20 * time.Millisecond)
				ctx, cancel := context.WithTimeout(context.Background(), time.Second)
				defer cancel()
				if err := f.server.Stop(ctx); err != nil {
					t.Fatal(err)
				}
				select {
				case err := <-done:
					if err == nil {
						t.Fatal("Stop during CPU wait returned local completion")
					}
				case <-ctx.Done():
					t.Fatal("Stop failed to join CPU debt wait")
				}
			}
			if _, exists, err := f.server.Get(w.Job); err != nil || exists || f.auth.opens.Load() != 0 {
				t.Fatal("preclaim CPU cancellation consumed nonce/writer", exists, err)
			}
		})
	}
}

type serveMeasuredCPUWriter struct{ net.Conn }

func (w *serveMeasuredCPUWriter) Write(input []byte) (int, error) {
	n, err := w.Conn.Write(input)
	if err != nil {
		return n, err
	}
	var before, after syscall.Rusage
	_ = syscall.Getrusage(syscall.RUSAGE_SELF, &before)
	block := bytes.Repeat([]byte("PUBLIC actual transport processing"), 2048)
	for {
		sum := sha512.Sum512(block)
		block[0] ^= sum[0]
		_ = syscall.Getrusage(syscall.RUSAGE_SELF, &after)
		used := after.Utime.Nano() + after.Stime.Nano() - before.Utime.Nano() - before.Stime.Nano()
		if used >= 20*int64(time.Millisecond) {
			break
		}
	}
	return n, nil
}
func TestP0910ServeChunkCPUDutyLateCancellationKeepsAcceptedBytesUnknown(t *testing.T) {
	f := newServeFixture(t, bytes.Repeat([]byte("PUBLIC"), 32))
	sender, receiver := net.Pipe()
	got := serveReceive(t, receiver)
	f.auth.open = func(context.Context) (c.ServeWriter, error) { return &serveMeasuredCPUWriter{sender}, nil }
	w, d, _, _ := f.request("cpu-late-original", "cpu-late-nonce", 0, 64)
	w.Limits.CPUMilli = "10"
	w.Limits.DurationMillis = "5000"
	w, input, sig := f.bind(w, d)
	ctx, cancel := context.WithTimeout(context.Background(), 750*time.Millisecond)
	defer cancel()
	record, err := f.server.Serve(ctx, w, input, sig)
	if !errors.Is(err, context.DeadlineExceeded) || record.State != "UNKNOWN" || record.Usage.BytesWritten != "64" || !bytes.Equal(serveReadResult(t, got), f.data[:64]) {
		t.Fatal("CPU debt cancellation lost actual accepted bytes or reported completion", record, err)
	}
	assertServeNoAuthority(t, record)
	before := f.auth.opens.Load()
	original, err := f.server.Serve(context.Background(), w, input, sig)
	if !errors.Is(err, c.ErrServeUnknown) || !reflect.DeepEqual(original, record) || f.auth.opens.Load() != before {
		t.Fatal("CPU-late UNKNOWN automatically resent", err)
	}
}

type serveFixtureAuthority struct {
	pub           ed25519.PublicKey
	open          func(context.Context) (c.ServeWriter, error)
	verifyHook    func(context.Context) error
	verifications atomic.Int32
	opens         atomic.Int32
}

func serveFixturePayload(w c.Work, input []byte) []byte {
	raw, _ := json.Marshal(struct {
		Work  c.Work    `json:"work"`
		Input c.Binding `json:"input"`
	}{w, c.Bind(input)})
	return raw
}
func (a *serveFixtureAuthority) VerifyServeRequest(ctx context.Context, w c.Work, d c.ServeDescriptor, input, evidence []byte) error {
	a.verifications.Add(1)
	if e := ctx.Err(); e != nil {
		return e
	}
	if !ed25519.Verify(a.pub, serveFixturePayload(w, input), evidence) {
		return c.ErrDenied
	}
	if a.verifyHook != nil {
		return a.verifyHook(ctx)
	}
	return nil
}
func (a *serveFixtureAuthority) OpenApprovedServe(ctx context.Context, w c.Work, d c.ServeDescriptor, input, evidence []byte) (c.ServeWriter, error) {
	if e := a.VerifyServeRequest(ctx, w, d, input, evidence); e != nil {
		return nil, e
	}
	a.opens.Add(1)
	return a.open(ctx)
}

type serveFixture struct {
	store  *c.ObjectStore
	server *c.ChunkServer
	auth   *serveFixtureAuthority
	priv   ed25519.PrivateKey
	object c.PublicObject
	data   []byte
	dir    string
}

func servePrivateDir(t *testing.T) string {
	t.Helper()
	p, e := filepath.EvalSymlinks(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	if e = os.Chmod(p, 0700); e != nil {
		t.Fatal(e)
	}
	return p
}
func newServeFixture(t *testing.T, data []byte) *serveFixture {
	t.Helper()
	store, e := c.OpenControlledObjectStore(servePrivateDir(t), 16<<20)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { _ = store.Close() })
	input, _ := json.Marshal(struct {
		Version  int    `json:"version"`
		ObjectID string `json:"objectId"`
		Data     string `json:"data"`
	}{1, "public-object", base64.StdEncoding.EncodeToString(data)})
	work := c.Work{Job: "store-original", Kind: c.StoreChunkKind, Issuer: "fixture-only", Input: c.Bind(input), Limits: c.Limits{CPUMilli: "1000", MemoryBytes: strconv.Itoa(4*len(input) + len(data) + (128 << 10)), StorageBytes: "4194304", EgressBytes: "0", DurationMillis: "5000"}, ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}
	receipt, e := store.Put(context.Background(), work, "fixture-store-nonce", input)
	if e != nil {
		t.Fatal(e)
	}
	pub, priv, e := ed25519.GenerateKey(rand.Reader)
	if e != nil {
		t.Fatal(e)
	}
	a := &serveFixtureAuthority{pub: pub, open: func(context.Context) (c.ServeWriter, error) { return nil, c.ErrDenied }}
	dir := servePrivateDir(t)
	server, e := c.OpenControlledChunkServer(dir, store, a)
	if e != nil {
		t.Fatal(e)
	}
	f := &serveFixture{store: store, server: server, auth: a, priv: priv, object: receipt.Object, data: append([]byte(nil), data...), dir: dir}
	t.Cleanup(func() { _ = f.server.Close(context.Background()) })
	return f
}
func (f *serveFixture) request(job, nonce string, offset, length int) (c.Work, c.ServeDescriptor, []byte, []byte) {
	expiry := time.Now().Add(time.Minute).UTC().Format(time.RFC3339Nano)
	d := c.ServeDescriptor{Version: 1, ObjectID: f.object.ObjectID, ObjectBinding: f.object.Binding, Offset: strconv.Itoa(offset), Length: strconv.Itoa(length), BytesPerSecond: "1048576", RequestID: nonce, Requester: "public-fixture-requester", ExpiresAt: expiry}
	raw, _ := json.Marshal(d)
	w := c.Work{Job: job, Kind: c.ServeChunkKind, Issuer: "fixture-only", Input: c.Bind(raw), Limits: c.Limits{CPUMilli: "1000", MemoryBytes: "262144", StorageBytes: "0", EgressBytes: strconv.Itoa(length), DurationMillis: "2500"}, ExpiresAt: expiry}
	return w, d, raw, ed25519.Sign(f.priv, serveFixturePayload(w, raw))
}
func (f *serveFixture) bind(w c.Work, d c.ServeDescriptor) (c.Work, []byte, []byte) {
	raw, _ := json.Marshal(d)
	w.Input = c.Bind(raw)
	return w, raw, ed25519.Sign(f.priv, serveFixturePayload(w, raw))
}
func serveReceive(t *testing.T, conn net.Conn) <-chan []byte {
	t.Helper()
	done := make(chan []byte, 1)
	go func() { raw, _ := io.ReadAll(conn); _ = conn.Close(); done <- raw }()
	return done
}
func serveReadResult(t *testing.T, ch <-chan []byte) []byte {
	t.Helper()
	select {
	case raw := <-ch:
		return raw
	case <-time.After(3 * time.Second):
		t.Fatal("owned writer/reader did not finish")
		return nil
	}
}
func assertServeNoAuthority(t *testing.T, r c.ServeRecord) {
	t.Helper()
	if r.Class != c.SandboxClass || r.Authority || r.RemoteAcknowledged || r.Usage.CPUServiceVerified {
		t.Fatalf("promoted local transport: %+v", r)
	}
}

type serveShortWriter struct {
	net.Conn
	max     int
	fail    bool
	entered chan struct{}
	once    sync.Once
}

func (w *serveShortWriter) Write(p []byte) (int, error) {
	if w.entered != nil {
		w.once.Do(func() { close(w.entered) })
	}
	if w.max > 0 && len(p) > w.max {
		p = p[:w.max]
	}
	n, e := w.Conn.Write(p)
	if w.fail && e == nil {
		e = io.ErrUnexpectedEOF
	}
	return n, e
}

func TestP0910ServeChunkActualWriteRangeAndColdDuplicate(t *testing.T) {
	f := newServeFixture(t, []byte("PUBLIC 90071992547409931234567890 bytes retained exactly"))
	sender, receiver := net.Pipe()
	got := serveReceive(t, receiver)
	f.auth.open = func(context.Context) (c.ServeWriter, error) { return &serveShortWriter{Conn: sender, max: 7}, nil }
	w, _, input, sig := f.request("serve-exact", "original-request", 7, 32)
	rec, e := f.server.Serve(context.Background(), w, input, sig)
	if e != nil {
		t.Fatal(e)
	}
	if actual := serveReadResult(t, got); !bytes.Equal(actual, f.data[7:39]) {
		t.Fatalf("actual range mismatch: %q", actual)
	}
	if rec.State != "LOCAL_WRITTEN" || rec.Usage.BytesWritten != "32" || rec.Usage.BytesRead != "32" || rec.ObjectReceiptID != f.object.ReceiptID {
		t.Fatalf("wrong original record: %+v", rec)
	}
	assertServeNoAuthority(t, rec)
	again, e := f.server.Serve(context.Background(), w, input, sig)
	if e != nil || !reflect.DeepEqual(again, rec) || f.auth.opens.Load() != 1 {
		t.Fatalf("duplicate repeated write: %+v %v", again, e)
	}
	if e = f.server.Close(context.Background()); e != nil {
		t.Fatal(e)
	}
	f.server, e = c.OpenControlledChunkServer(f.dir, f.store, f.auth)
	if e != nil {
		t.Fatal(e)
	}
	cold, ok, e := f.server.Get(w.Job)
	if e != nil || !ok || !reflect.DeepEqual(cold, rec) {
		t.Fatalf("cold record changed: %+v %v", cold, e)
	}
	again, e = f.server.Serve(context.Background(), w, input, sig)
	if e != nil || !reflect.DeepEqual(again, rec) || f.auth.opens.Load() != 1 {
		t.Fatal("cold original resent", e)
	}
}

func TestP0910ServeChunkPartialWriteUnknownNeverResends(t *testing.T) {
	f := newServeFixture(t, bytes.Repeat([]byte("P"), 128))
	sender, receiver := net.Pipe()
	got := serveReceive(t, receiver)
	f.auth.open = func(context.Context) (c.ServeWriter, error) {
		return &serveShortWriter{Conn: sender, max: 5, fail: true}, nil
	}
	w, _, input, sig := f.request("serve-partial", "partial-nonce", 0, 64)
	rec, e := f.server.Serve(context.Background(), w, input, sig)
	if e == nil || rec.State != "UNKNOWN" || rec.Usage.BytesWritten != "5" || !rec.WriteOutcomeUncertain || len(serveReadResult(t, got)) != 5 {
		t.Fatalf("partial lost: %+v %v", rec, e)
	}
	assertServeNoAuthority(t, rec)
	if e = f.server.Close(context.Background()); e != nil {
		t.Fatal(e)
	}
	f.server, e = c.OpenControlledChunkServer(f.dir, f.store, f.auth)
	if e != nil {
		t.Fatal(e)
	}
	cold, e := f.server.Serve(context.Background(), w, input, sig)
	if !errors.Is(e, c.ErrServeUnknown) || !reflect.DeepEqual(cold, rec) || f.auth.opens.Load() != 1 {
		t.Fatalf("UNKNOWN reissued: %+v %v", cold, e)
	}
}

func TestP0910ServeChunkBlockedWriteCancellationAndStop(t *testing.T) {
	for _, mode := range []string{"cancel", "stop", "deadline"} {
		t.Run(mode, func(t *testing.T) {
			f := newServeFixture(t, bytes.Repeat([]byte("b"), 1024))
			sender, receiver := net.Pipe()
			defer receiver.Close()
			entered := make(chan struct{})
			f.auth.open = func(context.Context) (c.ServeWriter, error) {
				return &serveShortWriter{Conn: sender, entered: entered}, nil
			}
			w, d, input, sig := f.request("serve-blocked", "blocked-nonce", 0, 64)
			if mode == "deadline" {
				w.Limits.DurationMillis = "120"
				w, input, sig = f.bind(w, d)
			}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			type outcome struct {
				rec c.ServeRecord
				err error
			}
			done := make(chan outcome, 1)
			go func() { rec, e := f.server.Serve(ctx, w, input, sig); done <- outcome{rec, e} }()
			select {
			case <-entered:
			case <-time.After(2 * time.Second):
				t.Fatal("actual Write not entered")
			}
			if mode == "cancel" {
				cancel()
			}
			if mode == "stop" {
				stopCtx, stopCancel := context.WithTimeout(context.Background(), time.Second)
				defer stopCancel()
				if e := f.server.Stop(stopCtx); e != nil {
					t.Fatal(e)
				}
			}
			var out outcome
			select {
			case out = <-done:
			case <-time.After(2 * time.Second):
				t.Fatal("cancel did not join owned writer")
			}
			if out.err == nil || out.rec.State != "UNKNOWN" || out.rec.Usage.BytesWritten != "0" {
				t.Fatalf("bad cancellation record: %+v %v", out.rec, out.err)
			}
			assertServeNoAuthority(t, out.rec)
			if mode == "stop" {
				nw, _, ni, ns := f.request("new-after-stop", "new-nonce", 0, 64)
				if _, e := f.server.Serve(context.Background(), nw, ni, ns); !errors.Is(e, c.ErrStopped) {
					t.Fatal("stop reopened", e)
				}
			}
			_ = receiver.SetReadDeadline(time.Now().Add(time.Second))
			if _, e := receiver.Read(make([]byte, 1)); e == nil {
				t.Fatal("writer remained open after completion")
			}
		})
	}
}

func TestP0910ServeChunkBandwidthBudgetAndNonceBinding(t *testing.T) {
	f := newServeFixture(t, bytes.Repeat([]byte("rate"), 256))
	sender, receiver := net.Pipe()
	got := serveReceive(t, receiver)
	f.auth.open = func(context.Context) (c.ServeWriter, error) { return sender, nil }
	w, d, _, _ := f.request("serve-rate", "one-nonce", 0, 1024)
	d.BytesPerSecond = "4096"
	w, input, sig := f.bind(w, d)
	start := time.Now()
	rec, e := f.server.Serve(context.Background(), w, input, sig)
	if e != nil || time.Since(start) < 240*time.Millisecond || len(serveReadResult(t, got)) != 1024 {
		t.Fatalf("rate budget ignored: %+v %v", rec, e)
	}
	other := w
	other.Job = "another-job"
	other, oi, osig := f.bind(other, d)
	if _, e = f.server.Serve(context.Background(), other, oi, osig); !errors.Is(e, c.ErrConflict) || f.auth.opens.Load() != 1 {
		t.Fatal("request nonce reused", e)
	}
}

func TestP0910ServeChunkRejectsUnauthenticatedAndMalformedBeforeWriter(t *testing.T) {
	f := newServeFixture(t, bytes.Repeat([]byte("m"), 128))
	w, d, input, sig := f.request("serve-reject", "reject-nonce", 0, 64)
	badSig := append([]byte(nil), sig...)
	badSig[0] ^= 1
	if _, e := f.server.Serve(context.Background(), w, input, badSig); !errors.Is(e, c.ErrDenied) {
		t.Fatal("signature accepted", e)
	}
	if _, ok, e := f.server.Get(w.Job); e != nil || ok || f.auth.opens.Load() != 0 {
		t.Fatal("unverified request claimed nonce", e)
	}
	tests := []struct {
		name   string
		mutate func(*c.Work, *c.ServeDescriptor)
	}{
		{"offset-overflow", func(w *c.Work, d *c.ServeDescriptor) { d.Offset = "18446744073709551616" }},
		{"unsafe-number", func(w *c.Work, d *c.ServeDescriptor) { d.Length = "9007199254740993" }},
		{"leading-zero", func(w *c.Work, d *c.ServeDescriptor) { d.Offset = "00" }},
		{"wrong-object-binding", func(w *c.Work, d *c.ServeDescriptor) {
			if d.ObjectBinding.SHA512[0] == '0' {
				d.ObjectBinding.SHA512 = "1" + d.ObjectBinding.SHA512[1:]
			} else {
				d.ObjectBinding.SHA512 = "0" + d.ObjectBinding.SHA512[1:]
			}
		}},
		{"missing-object", func(w *c.Work, d *c.ServeDescriptor) { d.ObjectID = "not-managed" }},
		{"egress-exceeded", func(w *c.Work, d *c.ServeDescriptor) { w.Limits.EgressBytes = "63" }},
		{"storage-not-zero", func(w *c.Work, d *c.ServeDescriptor) { w.Limits.StorageBytes = "1" }},
		{"memory-too-small", func(w *c.Work, d *c.ServeDescriptor) { w.Limits.MemoryBytes = "1" }},
		{"zero-rate", func(w *c.Work, d *c.ServeDescriptor) { d.BytesPerSecond = "0" }},
		{"rate-cannot-fit", func(w *c.Work, d *c.ServeDescriptor) { d.BytesPerSecond = "1" }},
		{"excess-duration", func(w *c.Work, d *c.ServeDescriptor) { w.Limits.DurationMillis = "5001" }},
		{"expired", func(w *c.Work, d *c.ServeDescriptor) {
			d.ExpiresAt = time.Now().Add(-time.Second).UTC().Format(time.RFC3339Nano)
		}},
		{"path-in-id", func(w *c.Work, d *c.ServeDescriptor) { d.ObjectID = "../../secret" }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			tw, td := w, d
			tt.mutate(&tw, &td)
			tw, ti, ts := f.bind(tw, td)
			if _, e := f.server.Serve(context.Background(), tw, ti, ts); e == nil {
				t.Fatal("malformed request accepted")
			}
		})
	}
	for _, raw := range [][]byte{append([]byte(" "), input...), []byte(`{"version":1,"path":"/tmp/foreign"}`), append(append([]byte(nil), input...), []byte("{}")...)} {
		tw := w
		tw.Input = c.Bind(raw)
		if _, e := f.server.Serve(context.Background(), tw, raw, sig); e == nil {
			t.Fatal("noncanonical/unknown field accepted")
		}
	}
	if f.auth.opens.Load() != 0 {
		t.Fatal("bad input acquired writer")
	}
}

func TestP0910ServeChunkCancelPureAdmissionAndPreserveForeignJournal(t *testing.T) {
	f := newServeFixture(t, bytes.Repeat([]byte("c"), 128))
	entered := make(chan struct{})
	f.auth.verifyHook = func(ctx context.Context) error { close(entered); <-ctx.Done(); return ctx.Err() }
	w, _, input, sig := f.request("serve-verify-cancel", "verify-nonce", 0, 64)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { _, e := f.server.Serve(ctx, w, input, sig); done <- e }()
	<-entered
	cancel()
	if e := <-done; !errors.Is(e, context.Canceled) {
		t.Fatal(e)
	}
	if _, ok, e := f.server.Get(w.Job); e != nil || ok || f.auth.opens.Load() != 0 {
		t.Fatal("cancelled verification wrote claim")
	}
	foreign := filepath.Join(f.dir, "serve.json.tmp")
	if e := os.WriteFile(foreign, []byte("foreign unfinished"), 0600); e != nil {
		t.Fatal(e)
	}
	f.auth.verifyHook = nil
	if _, e := f.server.Serve(context.Background(), w, input, sig); e == nil {
		t.Fatal("foreign tmp overwritten")
	}
	raw, e := os.ReadFile(foreign)
	if e != nil || string(raw) != "foreign unfinished" {
		t.Fatal("foreign data removed")
	}
	// Remove only this test's exact known file, then normal product shutdown.
	if e = os.Remove(foreign); e != nil {
		t.Fatal(e)
	}
	if _, e = c.OpenControlledChunkServer(f.dir, f.store, f.auth); e == nil {
		t.Fatal("second live writer acquired journal")
	}
}

func TestP0910ServeChunkInterruptedJournalLoadsUnknownWithoutTransport(t *testing.T) {
	f := newServeFixture(t, bytes.Repeat([]byte("i"), 128))
	sender, receiver := net.Pipe()
	got := serveReceive(t, receiver)
	f.auth.open = func(context.Context) (c.ServeWriter, error) {
		return &serveShortWriter{Conn: sender, max: 5, fail: true}, nil
	}
	w, _, input, sig := f.request("retained-original", "retained-nonce", 0, 64)
	rec, e := f.server.Serve(context.Background(), w, input, sig)
	if e == nil {
		t.Fatal("expected partial write")
	}
	_ = serveReadResult(t, got)
	if e = f.server.Close(context.Background()); e != nil {
		t.Fatal(e)
	}
	// Controlled cold-load fixture represents the last persisted in-progress
	// checkpoint. This is not an assertion that a physical process was killed.
	var checkpoint struct {
		Version int                      `json:"version"`
		Stopped bool                     `json:"stopped"`
		Jobs    map[string]c.ServeRecord `json:"jobs"`
		Nonces  map[string]string        `json:"nonces"`
	}
	path := filepath.Join(f.dir, "serve.json")
	if legacy, e := productstore.Load(path, &checkpoint); e != nil || legacy {
		t.Fatal(e)
	}
	pending := checkpoint.Jobs[w.Job]
	pending.State = "STARTED"
	pending.Failure = ""
	checkpoint.Jobs[w.Job] = pending
	if e = productstore.Save(path, checkpoint); e != nil {
		t.Fatal(e)
	}
	f.server, e = c.OpenControlledChunkServer(f.dir, f.store, f.auth)
	if e != nil {
		t.Fatal(e)
	}
	loaded, ok, e := f.server.Get(w.Job)
	if e != nil || !ok || loaded.State != "UNKNOWN" || loaded.Failure != "PROCESS_INTERRUPTED" || loaded.ReceiptID != rec.ReceiptID || loaded.Usage.BytesWritten != "5" || !loaded.WriteOutcomeUncertain {
		t.Fatalf("interrupted original lost: %+v %v", loaded, e)
	}
	if _, e = f.server.Serve(context.Background(), w, input, sig); !errors.Is(e, c.ErrServeUnknown) || f.auth.opens.Load() != 1 {
		t.Fatal("cold pending reacquired transport", e)
	}
}

func TestP0910ServeChunkActiveCapacityAndDuplicateDoNotAcquireWriter(t *testing.T) {
	f := newServeFixture(t, bytes.Repeat([]byte("q"), 128))
	sender, receiver := net.Pipe()
	defer receiver.Close()
	entered := make(chan struct{})
	f.auth.open = func(context.Context) (c.ServeWriter, error) {
		return &serveShortWriter{Conn: sender, entered: entered}, nil
	}
	w, _, input, sig := f.request("active-job", "active-nonce", 0, 64)
	done := make(chan error, 1)
	go func() { _, e := f.server.Serve(context.Background(), w, input, sig); done <- e }()
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("writer did not enter")
	}
	if _, e := f.server.Serve(context.Background(), w, input, sig); !errors.Is(e, c.ErrServeUnknown) {
		t.Fatal("active duplicate rescheduled", e)
	}
	other, _, oi, osig := f.request("other-job", "other-nonce", 0, 64)
	if _, e := f.server.Serve(context.Background(), other, oi, osig); !errors.Is(e, c.ErrCapacity) {
		t.Fatal("capacity released before writer finished", e)
	}
	if f.auth.opens.Load() != 1 {
		t.Fatal("duplicate acquired extra writer")
	}
	if e := f.server.Stop(context.Background()); e != nil {
		t.Fatal(e)
	}
	if e := <-done; e == nil {
		t.Fatal("stopped write succeeded")
	}
}

func TestP0910ServeChunkNormalCloseRecovery(t *testing.T) {
	for _, mode := range []string{"idle-new-session", "active-new-session", "explicit-stop-persists", "nil-authority-denied"} {
		t.Run(mode, func(t *testing.T) {
			f := newServeFixture(t, bytes.Repeat([]byte("new-session"), 16))
			if mode == "nil-authority-denied" {
				fresh := servePrivateDir(t)
				if _, e := c.OpenControlledChunkServer(fresh, f.store, nil); !errors.Is(e, c.ErrDenied) {
					t.Fatal("missing original request authority enabled", e)
				}
				files, e := os.ReadDir(fresh)
				if e != nil || len(files) != 0 {
					t.Fatal("denied constructor changed storage", e)
				}
				return
			}
			if mode == "explicit-stop-persists" {
				if e := f.server.Stop(context.Background()); e != nil {
					t.Fatal(e)
				}
				if e := f.server.Close(context.Background()); e != nil {
					t.Fatal(e)
				}
				reopened, e := c.OpenControlledChunkServer(f.dir, f.store, f.auth)
				if e != nil {
					t.Fatal(e)
				}
				f.server = reopened
				w, _, input, sig := f.request("after-explicit-stop", "fresh-stopped-nonce", 0, 64)
				if _, e = f.server.Serve(context.Background(), w, input, sig); !errors.Is(e, c.ErrStopped) || f.auth.opens.Load() != 0 {
					t.Fatal("explicit Stop lost on cold open", e)
				}
				return
			}
			oldW, _, oldInput, oldSig := f.request("old-session-original", "old-session-nonce", 0, 64)
			sender, receiver := net.Pipe()
			var original c.ServeRecord
			if mode == "active-new-session" {
				entered := make(chan struct{})
				f.auth.open = func(context.Context) (c.ServeWriter, error) {
					return &serveShortWriter{Conn: sender, entered: entered}, nil
				}
				type outcome struct {
					rec c.ServeRecord
					err error
				}
				done := make(chan outcome, 1)
				go func() {
					rec, e := f.server.Serve(context.Background(), oldW, oldInput, oldSig)
					done <- outcome{rec, e}
				}()
				select {
				case <-entered:
				case <-time.After(time.Second):
					t.Fatal("actual old Write did not enter")
				}
				shutdown, cancel := context.WithTimeout(context.Background(), time.Second)
				defer cancel()
				if e := f.server.Close(shutdown); e != nil {
					t.Fatal(e)
				}
				out := <-done
				original = out.rec
				if out.err == nil || original.State != "UNKNOWN" || original.Usage.BytesWritten != "0" {
					t.Fatalf("normal shutdown lost in-flight original: %+v %v", out.rec, out.err)
				}
				_ = receiver.Close()
			} else {
				got := serveReceive(t, receiver)
				f.auth.open = func(context.Context) (c.ServeWriter, error) { return sender, nil }
				var e error
				original, e = f.server.Serve(context.Background(), oldW, oldInput, oldSig)
				if e != nil {
					t.Fatal(e)
				}
				_ = serveReadResult(t, got)
				if e = f.server.Close(context.Background()); e != nil {
					t.Fatal(e)
				}
			}
			if e := f.server.Close(context.Background()); e != nil {
				t.Fatal("Close is not idempotent", e)
			}
			reopened, e := c.OpenControlledChunkServer(f.dir, f.store, f.auth)
			if e != nil {
				t.Fatal(e)
			}
			f.server = reopened
			old, ok, e := f.server.Get(oldW.Job)
			if e != nil || !ok || !reflect.DeepEqual(old, original) {
				t.Fatal("ordinary close changed retained original", e)
			}
			before := f.auth.opens.Load()
			old, e = f.server.Serve(context.Background(), oldW, oldInput, oldSig)
			if original.State == "UNKNOWN" && !errors.Is(e, c.ErrServeUnknown) {
				t.Fatal("UNKNOWN lost", e)
			}
			if original.State == "LOCAL_WRITTEN" && e != nil {
				t.Fatal(e)
			}
			if !reflect.DeepEqual(old, original) || f.auth.opens.Load() != before {
				t.Fatal("original reissued after close")
			}
			nextSender, nextReceiver := net.Pipe()
			got := serveReceive(t, nextReceiver)
			f.auth.open = func(context.Context) (c.ServeWriter, error) { return nextSender, nil }
			nw, _, ni, ns := f.request("new-session-job", "new-session-nonce", 3, 64)
			rec, e := f.server.Serve(context.Background(), nw, ni, ns)
			if e != nil || rec.State != "LOCAL_WRITTEN" || f.auth.opens.Load() != before+1 || !bytes.Equal(serveReadResult(t, got), f.data[3:67]) {
				t.Fatalf("normal restart incorrectly sealed fresh consent/request: %+v %v", rec, e)
			}
			assertServeNoAuthority(t, rec)
		})
	}
}

func TestP0910ServeChunkUnknownBackupPreserved(t *testing.T) {
	for _, mode := range []string{"foreign-backup", "orphan-backup", "foreign-originals"} {
		t.Run(mode, func(t *testing.T) {
			f := newServeFixture(t, bytes.Repeat([]byte("b"), 128))
			w, _, input, sig := f.request("original-backup-job", "original-backup-nonce", 0, 64)
			if _, e := f.server.Serve(context.Background(), w, input, sig); e == nil {
				t.Fatal("fixture requires denied transport after durable claim")
			}
			if e := f.server.Close(context.Background()); e != nil {
				t.Fatal(e)
			}
			path := filepath.Join(f.dir, "serve.json")
			backup := path + ".bak"
			switch mode {
			case "foreign-backup":
				if e := os.WriteFile(backup, []byte("unrecognized preserved backup"), 0600); e != nil {
					t.Fatal(e)
				}
			case "orphan-backup":
				if e := os.Remove(path); e != nil {
					t.Fatal(e)
				}
			case "foreign-originals":
				var checkpoint struct {
					Version int                      `json:"version"`
					Stopped bool                     `json:"stopped"`
					Jobs    map[string]c.ServeRecord `json:"jobs"`
					Nonces  map[string]string        `json:"nonces"`
				}
				if _, e := productstore.Load(backup, &checkpoint); e != nil {
					t.Fatal(e)
				}
				// Still-valid productstore envelope, but no longer this journal's original.
				for id, r := range checkpoint.Jobs {
					r.ObjectReceiptID = "foreign-public-receipt"
					checkpoint.Jobs[id] = r
				}
				if e := productstore.Save(backup, checkpoint); e != nil {
					t.Fatal(e)
				}
			}
			before, e := os.ReadFile(backup)
			if e != nil {
				t.Fatal(e)
			}
			if opened, e := c.OpenControlledChunkServer(f.dir, f.store, f.auth); e == nil {
				_ = opened.Close(context.Background())
				t.Fatal("unknown backup adopted/overwritten")
			}
			after, e := os.ReadFile(backup)
			if e != nil || !bytes.Equal(before, after) {
				t.Fatal("unknown backup changed", e)
			}
			if mode == "orphan-backup" {
				if _, e = os.Lstat(path); !errors.Is(e, os.ErrNotExist) {
					t.Fatal("missing primary silently restored")
				}
			}
		})
	}
}
