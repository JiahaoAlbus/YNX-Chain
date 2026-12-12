package cloud

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

// PUBLIC admission only: the actual service, CLI private receipt and Web
// observer run against one isolated loopback server and cold service restart.
func TestP04OriginalGrantCLIWebLostReceiptColdHTTP(t *testing.T) {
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
	obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC_grant_web", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	e := testWalletEnvelope(t, s, "cloud", "PUBLIC_GRANT_WEB", []string{"permissions.manage"})
	token, _, err := s.CreateSession(context.Background(), e)
	if err != nil {
		t.Fatal(err)
	}
	e = testWalletEnvelope(t, s, "cloud", "PUBLIC_GRANT_WEB_READONLY", []string{"files.write"})
	limitedToken, _, err := s.CreateSession(context.Background(), e)
	if err != nil {
		t.Fatal(err)
	}
	handler, _ := h.Handler()
	var mu sync.RWMutex
	var writes atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.RLock()
		defer mu.RUnlock()
		if r.Method == "PUT" && strings.Contains(r.URL.Path, "/grant-operations/") {
			writes.Add(1)
			recorded := httptest.NewRecorder()
			handler.ServeHTTP(recorded, r)
			if recorded.Code != 200 {
				t.Errorf("original grant: %d %s", recorded.Code, recorded.Body.String())
			}
			conn, _, err := w.(http.Hijacker).Hijack()
			if err == nil {
				_ = conn.Close()
			}
			return
		}
		handler.ServeHTTP(w, r)
	}))
	defer srv.Close()
	script, _ := filepath.Abs("../../apps/cloud/client/object-grant-web.fixture.mjs")
	root := t.TempDir()
	run := func(stage, selectedToken string) map[string]any {
		t.Helper()
		in, _ := json.Marshal(map[string]any{"base": srv.URL + "/api/v1", "token": selectedToken, "account": owner, "target": viewer, "objectID": obj.ID, "root": root, "stage": stage})
		cmd := exec.Command("node", script)
		cmd.Stdin = bytes.NewReader(in)
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		out, err := cmd.Output()
		if err != nil {
			t.Fatalf("%s: %v %s", stage, err, stderr.String())
		}
		var result map[string]any
		if err = json.Unmarshal(out, &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	lost := run("lost", token)
	denied := run("denied", limitedToken)
	if denied["requestID"] != lost["requestID"] || denied["state"] != "UNKNOWN" {
		t.Fatal("scope denial changed original", denied)
	}
	p04ClosePrivateHost(t, h)
	h = nil
	next, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	nextHandler, _ := next.Handler()
	mu.Lock()
	h = next
	handler = nextHandler
	mu.Unlock()
	s, _ = next.Service()
	cold := run("cold", token)
	if writes.Load() != 1 || lost["requestID"] != cold["requestID"] || cold["grantId"] == nil || len(s.state.Grants) != 1 {
		t.Fatal("same original not recovered", lost, cold, writes.Load())
	}
	if err = s.RevokeSession(token); err != nil {
		t.Fatal(err)
	}
	revoked := run("denied", token)
	if revoked["requestID"] != lost["requestID"] || revoked["state"] != "COMMITTED" || writes.Load() != 1 {
		t.Fatal("revocation changed original", revoked)
	}
}
