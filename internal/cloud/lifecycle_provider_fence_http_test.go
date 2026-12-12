package cloud

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// Real loopback handler and persisted lifecycle operation, with a PUBLIC held provider.
func TestP04LifecycleFenceAfterProviderPreservesOriginalHTTP(t *testing.T) {
	for _, providerFails := range []bool{false, true} {
		name := "provider-result"
		if providerFails {
			name = "provider-error"
		}
		t.Run(name, func(t *testing.T) { p04LifecycleFenceAfterProviderHTTP(t, providerFails) })
	}
}

func p04LifecycleFenceAfterProviderHTTP(t *testing.T, providerFails bool) {
	t.Helper()
	s := p04Service(t)
	obj := p04File(t, s, p04Owner)
	s.cfg.WalletVerifier = acceptWallet{}
	started, release := make(chan struct{}), make(chan struct{})
	var releaseOnce sync.Once
	store := &lifecycleTestStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}, started: started, release: release, fail: providerFails}
	s.cfg.ObjectStore = store
	env := testWalletEnvelope(t, s, "cloud", "PUBLIC_LIFECYCLE_PROVIDER_FENCE", []string{"files.write"})
	env.WalletApproval.Account = p04Owner
	token, _, err := s.CreateSession(context.Background(), env)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(NewServer(s).Handler())
	defer server.Close()
	defer releaseOnce.Do(func() { close(release) })
	type response struct {
		status int
		body   []byte
		err    error
	}
	done := make(chan response, 1)
	go func() {
		req, e := http.NewRequestWithContext(context.Background(), http.MethodPost, server.URL+"/api/v1/objects/"+obj.ID+"/storage-class", strings.NewReader(`{"target":"cold"}`))
		if e != nil {
			done <- response{err: e}
			return
		}
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		r, e := server.Client().Do(req)
		if e != nil {
			done <- response{err: e}
			return
		}
		defer r.Body.Close()
		raw, e := io.ReadAll(r.Body)
		done <- response{status: r.StatusCode, body: raw, err: e}
	}()
	select {
	case <-started:
	case <-time.After(10 * time.Second):
		t.Fatal("provider was not entered")
	}
	cause := errors.New("PUBLIC unrelated post-rename sync failure")
	s.cfg.stateDirectorySync = func(string) error { return cause }
	if _, err = s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFolder, Name: "PUBLIC unrelated"}); !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, cause) {
		t.Fatalf("unrelated UNKNOWN: %v", err)
	}
	releaseOnce.Do(func() { close(release) })
	var got response
	select {
	case got = <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("original HTTP request did not finish")
	}
	if got.err != nil {
		t.Fatal(got.err)
	}
	var view struct {
		Outcome      string `json:"outcome"`
		TransitionID string `json:"transitionId"`
	}
	if err = json.Unmarshal(got.body, &view); err != nil {
		t.Fatal(err)
	}
	if got.status != http.StatusServiceUnavailable || view.Outcome != "UNKNOWN" || view.TransitionID == "" || strings.Contains(string(got.body), "PUBLIC unrelated") || strings.Contains(string(got.body), s.cfg.ObjectDir) {
		t.Errorf("original HTTP response lost identity: %d %s", got.status, got.body)
	}
	s.cfg.stateDirectorySync = syncObjectDirectory
	if _, err = s.ReconcileObjectCommit(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err = s.RecoverPendingStorageTransitions(context.Background(), 4); !errors.Is(err, ErrStorageTransitionUnknown) {
		t.Errorf("pending original lost: %v", err)
	}
	transitions, err := s.StorageTransitions(p04Owner, "cloud", obj.ID)
	if err != nil || len(transitions) != 1 || transitions[0].ID != view.TransitionID || transitions[0].Status != "pending" {
		t.Errorf("original transition mismatch: %+v %v", transitions, err)
	}
	store.mu.Lock()
	calls := len(store.calls)
	store.mu.Unlock()
	if calls != 1 {
		t.Fatalf("provider calls=%d", calls)
	}
	cfg := s.cfg
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	cold, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer cold.Close()
	if _, err = cold.RecoverPendingStorageTransitions(context.Background(), 4); !errors.Is(err, ErrStorageTransitionUnknown) {
		t.Fatalf("cold UNKNOWN lost: %v", err)
	}
	store.mu.Lock()
	calls = len(store.calls)
	store.mu.Unlock()
	if calls != 1 {
		t.Fatalf("cold replay calls=%d", calls)
	}
}
