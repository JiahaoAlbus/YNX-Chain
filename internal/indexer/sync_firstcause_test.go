package indexer

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestSyncPreservesLatchedDirectoryFailureBeforeRPC(t *testing.T) {
	var requests atomic.Int64
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		requests.Add(1)
		http.Error(w, "private RPC failure", http.StatusBadGateway)
	}))
	defer upstream.Close()
	dir := t.TempDir()
	index, err := New(Config{RPCURL: upstream.URL, StorePath: filepath.Join(dir, "checkpoint.json")})
	if err != nil {
		t.Fatal(err)
	}
	first := &os.PathError{Op: "sync", Path: dir, Err: errors.New("injected disk failure")}
	index.store.directorySync = func(string) error { return first }
	if _, err := index.store.UpsertBlock("source", mergedStoreStatus(1), mergedStoreBlock(1, "block-one", "")); err != first {
		t.Fatalf("actual failure=%v", err)
	}
	if _, err := index.SyncOnce(context.Background()); err != first {
		t.Errorf("sync did not preserve first cause: %v", err)
	}
	srv := NewServer(index)
	w := httptest.NewRecorder()
	srv.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/sync", nil))
	var body publicError
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusServiceUnavailable || body.Code != "store_unavailable" || strings.Contains(w.Body.String(), dir) || strings.Contains(w.Body.String(), "private") {
		t.Errorf("sync status=%d body=%s", w.Code, w.Body.String())
	}
	w = httptest.NewRecorder()
	srv.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/health", nil))
	if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), "store_unavailable") {
		t.Errorf("health status=%d body=%s", w.Code, w.Body.String())
	}
	if requests.Load() != 0 {
		t.Errorf("RPC requests after latched failure=%d", requests.Load())
	}
	if _, err := index.store.Load(); err != first {
		t.Errorf("Store lost original object: %v", err)
	}
	index.store.mu.Lock()
	whileBusy := make(chan error, 1)
	go func() { _, err := index.SyncOnce(context.Background()); whileBusy <- err }()
	select {
	case err := <-whileBusy:
		index.store.mu.Unlock()
		if err != first {
			t.Errorf("atomic preflight lost cause: %v", err)
		}
	case <-time.After(time.Second):
		index.store.mu.Unlock()
		t.Fatal("observed cause waited for Store mutex")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := index.SyncOnce(ctx); !errors.Is(err, context.Canceled) {
		t.Errorf("canceled context=%v", err)
	}
}

func TestSyncCanceledContextKeepsHTTPClientError(t *testing.T) {
	index, err := New(Config{RPCURL: "http://127.0.0.1:1", StorePath: filepath.Join(t.TempDir(), "checkpoint.json")})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, want := index.client.Status(ctx)
	_, got := index.SyncOnce(ctx)
	if want == nil || got == nil || reflect.TypeOf(got) != reflect.TypeOf(want) || got.Error() != want.Error() || !errors.Is(got, context.Canceled) {
		t.Fatalf("want=%T %v got=%T %v", want, want, got, got)
	}
	first := errors.New("latched directory failure")
	index.store.directorySync = func(string) error { return first }
	if _, err := index.store.UpsertBlock("source", mergedStoreStatus(1), mergedStoreBlock(1, "one", "")); err != first {
		t.Fatalf("mutation=%v", err)
	}
	_, got = index.SyncOnce(ctx)
	if got == nil || reflect.TypeOf(got) != reflect.TypeOf(want) || got.Error() != want.Error() || !errors.Is(got, context.Canceled) {
		t.Fatalf("latched, want=%T %v got=%T %v", want, want, got, got)
	}
}

func TestSyncOrdinaryRPCFailureKeepsOriginalStatus(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "private RPC failure", http.StatusBadGateway)
	}))
	defer upstream.Close()
	index, err := New(Config{RPCURL: upstream.URL, StorePath: filepath.Join(t.TempDir(), "checkpoint.json")})
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	NewServer(index).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/sync", nil))
	var body publicError
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusBadGateway || body.Code != "chain_rpc_unavailable" || strings.Contains(w.Body.String(), "private") {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
}

func TestSyncPreflightCancellationWhileStoreBusy(t *testing.T) {
	index, err := New(Config{RPCURL: "http://127.0.0.1:1", StorePath: filepath.Join(t.TempDir(), "checkpoint.json")})
	if err != nil {
		t.Fatal(err)
	}
	index.store.mu.Lock()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	done := make(chan error, 1)
	go func() { _, err := index.SyncOnce(ctx); done <- err }()
	select {
	case err := <-done:
		index.store.mu.Unlock()
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("err=%v", err)
		}
	case <-time.After(time.Second):
		index.store.mu.Unlock()
		t.Fatal("preflight did not stop on cancellation")
	}
	index.store.mu.Lock()
	requestCtx, requestCancel := context.WithCancel(context.Background())
	requestCancel()
	requestDone := make(chan int, 1)
	go func() {
		w := httptest.NewRecorder()
		NewServer(index).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/sync", nil).WithContext(requestCtx))
		requestDone <- w.Code
	}()
	select {
	case <-requestDone:
		index.store.mu.Unlock()
	case <-time.After(time.Second):
		index.store.mu.Unlock()
		t.Fatal("HTTP cancellation blocked on Store lock")
	}
}

func TestSyncRPCFailureClassificationDoesNotWaitForBusyStore(t *testing.T) {
	requestStarted := make(chan struct{})
	finishRequest := make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		close(requestStarted)
		<-finishRequest
		http.Error(w, "temporary RPC failure", http.StatusBadGateway)
	}))
	defer upstream.Close()
	index, err := New(Config{RPCURL: upstream.URL, StorePath: filepath.Join(t.TempDir(), "checkpoint.json")})
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan int, 1)
	go func() {
		w := httptest.NewRecorder()
		NewServer(index).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/sync", nil))
		done <- w.Code
	}()
	select {
	case <-requestStarted:
	case <-time.After(time.Second):
		close(finishRequest)
		t.Fatal("RPC was not started")
	}
	// Hold the Store only after the preflight has completed. A failed RPC must
	// not wait without a deadline for a second Store inspection.
	index.store.mu.Lock()
	close(finishRequest)
	select {
	case code := <-done:
		index.store.mu.Unlock()
		if code != http.StatusBadGateway {
			t.Fatalf("status=%d", code)
		}
	case <-time.After(time.Second):
		index.store.mu.Unlock()
		t.Fatal("RPC error classification blocked on Store lock")
	}
}

func TestSyncReportsStoreFailureRaisedDuringSync(t *testing.T) {
	block := mergedStoreBlock(1, blockHash(1), "")
	status := mergedStoreStatus(1)
	status.EarliestBlockHeight = 1
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/status":
			_ = json.NewEncoder(w).Encode(status)
		case "/blocks/1":
			_ = json.NewEncoder(w).Encode(block)
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	dir := t.TempDir()
	index, err := New(Config{RPCURL: upstream.URL, StorePath: filepath.Join(dir, "checkpoint.json")})
	if err != nil {
		t.Fatal(err)
	}
	first := &os.PathError{Op: "sync", Path: dir, Err: errors.New("injected disk failure")}
	index.store.directorySync = func(string) error { return first }
	srv := NewServer(index)
	w := httptest.NewRecorder()
	srv.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/sync", nil))
	var body publicError
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusServiceUnavailable || body.Code != "store_unavailable" || strings.Contains(w.Body.String(), dir) {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	if _, err := index.store.Load(); err != first {
		t.Fatalf("first cause=%v", err)
	}
	w = httptest.NewRecorder()
	srv.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/sync", nil))
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusServiceUnavailable || body.Code != "store_unavailable" {
		t.Fatalf("observed failure: status=%d body=%s", w.Code, w.Body.String())
	}
}

func TestSyncBusyStoreDoesNotBlockOrdinaryRPCFailure(t *testing.T) {
	var calls atomic.Int64
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		http.Error(w, "unexpected", http.StatusInternalServerError)
	}))
	defer upstream.Close()
	index, err := New(Config{RPCURL: upstream.URL, StorePath: filepath.Join(t.TempDir(), "checkpoint.json")})
	if err != nil {
		t.Fatal(err)
	}
	index.store.mu.Lock()
	done := make(chan int, 1)
	go func() {
		w := httptest.NewRecorder()
		NewServer(index).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/sync", nil))
		done <- w.Code
	}()
	select {
	case status := <-done:
		index.store.mu.Unlock()
		if status != http.StatusBadGateway || calls.Load() != 1 {
			t.Fatalf("status=%d calls=%d", status, calls.Load())
		}
	case <-time.After(time.Second):
		index.store.mu.Unlock()
		t.Fatal("busy preflight waited indefinitely")
	}
}

type syncRoundTripper func(*http.Request) (*http.Response, error)

func (f syncRoundTripper) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestSyncDoesNotInferRPCProvenanceFromSharedSentinel(t *testing.T) {
	dir := t.TempDir()
	index, err := New(Config{RPCURL: "https://synthetic.invalid", StorePath: filepath.Join(dir, "checkpoint.json")})
	if err != nil {
		t.Fatal(err)
	}
	shared := errors.New("same synthetic error")
	index.store.directorySync = func(string) error { return shared }
	var storeFailure error
	index.client.httpClient.Transport = syncRoundTripper(func(*http.Request) (*http.Response, error) {
		_, storeFailure = index.store.UpsertBlock("source", mergedStoreStatus(1), mergedStoreBlock(1, "block-one", ""))
		return nil, shared
	})
	w := httptest.NewRecorder()
	NewServer(index).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/sync", nil))
	var body publicError
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if storeFailure != shared || w.Code != http.StatusBadGateway || body.Code != "chain_rpc_unavailable" {
		t.Fatalf("store=%v status=%d body=%s", storeFailure, w.Code, w.Body.String())
	}
}

func TestSyncReportsBothRollbackDirectoryFailures(t *testing.T) {
	for _, mode := range []string{"source-height", "fork"} {
		t.Run(mode, func(t *testing.T) {
			source := newMigrationSource(100, 103, nil)
			upstream := httptest.NewServer(source)
			defer upstream.Close()
			dir := t.TempDir()
			index, err := New(Config{RPCURL: upstream.URL, StorePath: filepath.Join(dir, "checkpoint.json"), MaxReorgDepth: 8})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := index.SyncOnce(context.Background()); err != nil {
				t.Fatal(err)
			}
			if mode == "source-height" {
				source.truncate(101)
			} else {
				source.reorg(102, 104, nil)
			}
			first := &os.PathError{Op: "sync", Path: dir, Err: errors.New("injected checkpoint sync failure")}
			calls := 0
			index.store.snapshotDirectorySync = func(string) error { calls++; return first }
			srv := NewServer(index)
			w := httptest.NewRecorder()
			srv.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/sync", nil))
			var body publicError
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if calls != 1 || w.Code != http.StatusServiceUnavailable || body.Code != "store_unavailable" || strings.Contains(w.Body.String(), dir) {
				t.Fatalf("calls=%d status=%d body=%s", calls, w.Code, w.Body.String())
			}
			if _, err := index.store.Load(); err != first {
				t.Fatalf("Store first cause=%v", err)
			}
			if _, err := srv.SyncOnce(context.Background()); err != first {
				t.Fatalf("public Server.SyncOnce first cause=%v", err)
			}
		})
	}
}

func TestSyncRollbackPreRenameErrorKeepsOriginalStatus(t *testing.T) {
	source := newMigrationSource(100, 103, nil)
	upstream := httptest.NewServer(source)
	defer upstream.Close()
	dir := t.TempDir()
	path := filepath.Join(dir, "checkpoint.json")
	index, err := New(Config{RPCURL: upstream.URL, StorePath: path, MaxReorgDepth: 8})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := index.SyncOnce(context.Background()); err != nil {
		t.Fatal(err)
	}
	source.truncate(101)
	if err := os.Mkdir(path+".tmp", 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(path+".tmp", "keep"), []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	NewServer(index).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/sync", nil))
	if w.Code != http.StatusBadGateway {
		t.Fatalf("pre-rename failure status=%d body=%s", w.Code, w.Body.String())
	}
	if index.store.observedFailure.Load() != nil {
		t.Fatal("pre-rename failure was tagged as published")
	}
	keep, err := os.ReadFile(filepath.Join(path+".tmp", "keep"))
	if err != nil || string(keep) != "keep" {
		t.Fatalf("fixture changed: %q %v", keep, err)
	}
}

func TestSyncUnlatchedLoadErrorKeepsOriginalStatus(t *testing.T) {
	status := mergedStoreStatus(1)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _ = json.NewEncoder(w).Encode(status) }))
	defer upstream.Close()
	dir := t.TempDir()
	path := filepath.Join(dir, "checkpoint.json")
	if err := os.WriteFile(path, []byte("{incomplete"), 0600); err != nil {
		t.Fatal(err)
	}
	index, err := New(Config{RPCURL: upstream.URL, StorePath: path})
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	NewServer(index).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/sync", nil))
	if w.Code != http.StatusBadGateway || index.store.observedFailure.Load() != nil {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	raw, err := os.ReadFile(path)
	if err != nil || string(raw) != "{incomplete" {
		t.Fatalf("checkpoint changed: %q %v", raw, err)
	}
}

func TestSyncLoadObservesStoreFailureLatchedByStatusHandler(t *testing.T) {
	dir := t.TempDir()
	var index *Indexer
	first := &os.PathError{Op: "sync", Path: dir, Err: errors.New("injected directory sync failure")}
	mutationResult := make(chan error, 1)
	var blockRequests atomic.Int64
	status := mergedStoreStatus(1)
	status.EarliestBlockHeight = 1
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/status" {
			blockRequests.Add(1)
			http.NotFound(w, r)
			return
		}
		_, mutationErr := index.store.UpsertBlock("source", status, mergedStoreBlock(1, blockHash(1), ""))
		mutationResult <- mutationErr
		_ = json.NewEncoder(w).Encode(status)
	}))
	defer upstream.Close()
	var err error
	index, err = New(Config{RPCURL: upstream.URL, StorePath: filepath.Join(dir, "checkpoint.json")})
	if err != nil {
		t.Fatal(err)
	}
	index.store.directorySync = func(string) error { return first }
	srv := NewServer(index)
	w := httptest.NewRecorder()
	srv.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/sync", nil))
	var body publicError
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	var mutationErr error
	select {
	case mutationErr = <-mutationResult:
	case <-time.After(time.Second):
		t.Fatal("status mutation was not reached")
	}
	if mutationErr != first || w.Code != http.StatusServiceUnavailable || body.Code != "store_unavailable" || blockRequests.Load() != 0 {
		t.Fatalf("mutation=%v status=%d body=%s blocks=%d", mutationErr, w.Code, w.Body.String(), blockRequests.Load())
	}
}

func TestSyncRecordSourceStatusTagsAlreadyLatchedFault(t *testing.T) {
	store := NewStore(filepath.Join(t.TempDir(), "checkpoint.json"))
	loaded := make(chan error, 1)
	continueRecord := make(chan struct{})
	result := make(chan error, 1)
	go func() {
		_, err := store.load(true)
		loaded <- err
		<-continueRecord
		_, err = store.recordSourceStatus("source", mergedStoreStatus(1), true)
		result <- err
	}()
	if err := <-loaded; err != nil {
		close(continueRecord)
		t.Fatal(err)
	}
	first := errors.New("injected directory sync failure")
	store.directorySync = func(string) error { return first }
	if _, err := store.UpsertBlock("source", mergedStoreStatus(1), mergedStoreBlock(1, "one", "")); err != first {
		close(continueRecord)
		t.Fatalf("mutation=%v", err)
	}
	close(continueRecord)
	var err error
	select {
	case err = <-result:
	case <-time.After(time.Second):
		t.Fatal("record did not resume")
	}
	observed, ok := err.(*observedSyncStoreError)
	if !ok || observed.cause != first {
		t.Fatalf("observed=%T %v", err, err)
	}
	if _, err := store.RecordSourceStatus("source", mergedStoreStatus(1)); err != first {
		t.Fatalf("public cause=%v", err)
	}
}
