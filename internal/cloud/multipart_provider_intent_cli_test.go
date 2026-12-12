package cloud

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestP04MultipartProviderIntentCLIColdReadOnly(t *testing.T) {
	cfg := p04PrivateHostConfig(t)
	cfg.Cloud.WalletVerifier = acceptWallet{}
	h, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if h != nil {
			p04ClosePrivateHost(t, h)
		}
	}()
	s, _ := h.Service()
	token, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "PUBLIC_MPO_PROVIDER_INTENT", []string{"files.write"}))
	if err != nil {
		t.Fatal(err)
	}
	handler, _ := h.Handler()
	var mu sync.RWMutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { mu.RLock(); defer mu.RUnlock(); handler.ServeHTTP(w, r) }))
	defer srv.Close()
	node, err := exec.LookPath("node")
	if err != nil {
		t.Fatal(err)
	}
	script, _ := filepath.Abs("../../apps/cloud/client/multipart-cli.fixture.mjs")
	root := t.TempDir()
	run := func(stage string) {
		t.Helper()
		input, _ := json.Marshal(map[string]string{"base": srv.URL + "/api/v1", "writeToken": token, "readToken": token, "root": root, "stage": stage})
		cmd := exec.Command(node, script)
		cmd.Stdin = bytes.NewReader(input)
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		out, e := cmd.Output()
		if e != nil {
			t.Fatalf("CLI %s: %v %s", stage, e, stderr.String())
		}
		if !json.Valid(out) || strings.Contains(string(out), token) {
			t.Fatal("bad CLI output")
		}
	}
	run("normal-init")
	cause := errors.New("PUBLIC provider response unavailable")
	store := &p04PartFailStore{ObjectStore: s.cfg.ObjectStore, cause: cause}
	s.cfg.ObjectStore = store
	run("part-provider-fail")
	if store.calls.Load() != 1 {
		t.Fatal("provider was not entered exactly once", store.calls.Load())
	}
	run("part-intent-observe")
	if store.calls.Load() != 1 {
		t.Fatal("observation called provider", store.calls.Load())
	}
	p04ClosePrivateHost(t, h)
	h = nil
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	next, _ := h.Handler()
	mu.Lock()
	handler = next
	mu.Unlock()
	s, _ = h.Service()
	before, err := snapshotObjectState(s.state)
	if err != nil {
		t.Fatal(err)
	}
	run("part-intent-observe")
	after, err := snapshotObjectState(s.state)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("cold read changed original state", err)
	}
	if store.calls.Load() != 1 {
		t.Fatal("cold observation replayed provider", store.calls.Load())
	}
}
