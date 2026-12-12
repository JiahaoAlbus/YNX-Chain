package cloud

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestP04OriginalDownloadCLIRecoversPinnedVersionAfterRestartAndRevoke(t *testing.T) {
	// Real service, disk snapshots/blobs and independent CLI processes. Only the
	// Wallet verifier is a PUBLIC test fixture; no live account or Source claim.
	s := testService(t, nil)
	token, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "P04-PINNED-DOWNLOAD", []string{"files.read"}))
	if err != nil {
		t.Fatal(err)
	}
	obj, err := s.Create(context.Background(), viewer, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC-original.txt", MIME: "text/plain", Content: []byte("PUBLIC old version\x00")})
	if err != nil {
		t.Fatal(err)
	}
	grant, err := s.Grant(viewer, obj.ID, owner, "viewer", nil)
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.RWMutex
	var handler http.Handler = NewServerWithLimits(s, ServerLimits{MaxConcurrent: 16, RequestsPerMinute: 1000}).Handler()
	drop := true
	var targets []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		if strings.HasSuffix(r.URL.Path, "/content") {
			targets = append(targets, r.Method+" "+r.URL.RequestURI())
			if drop {
				drop = false
				c, _, e := w.(http.Hijacker).Hijack()
				mu.Unlock()
				if e != nil {
					t.Error(e)
					return
				}
				_ = c.Close()
				return
			}
		}
		h := handler
		mu.Unlock()
		h.ServeHTTP(w, r)
	}))
	defer server.Close()
	root := t.TempDir()
	if err = os.Chmod(root, 0700); err != nil {
		t.Fatal(err)
	}
	destination, receipt := filepath.Join(root, "verified.bin"), filepath.Join(root, "download.json")
	script, err := filepath.Abs("../../apps/cloud/client/cloud.mjs")
	if err != nil {
		t.Fatal(err)
	}
	node, err := exec.LookPath("node")
	if err != nil {
		t.Fatal(err)
	}
	run := func(wantFailure bool) map[string]any {
		t.Helper()
		cmd := exec.Command(node, script, "download-original", obj.ID, destination, receipt)
		cmd.Env = append(os.Environ(), "YNX_CLOUD_API="+server.URL+"/api/v1", "YNX_CLOUD_TOKEN="+token, "YNX_CLOUD_SESSION_FILE=", "YNX_CLOUD_LOCAL_HTTP=1")
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		stdout, e := cmd.Output()
		if wantFailure != (e != nil) {
			t.Fatalf("CLI failure=%v: %v %s", wantFailure, e, stderr.String())
		}
		if bytes.Contains(stdout, []byte(token)) || bytes.Contains(stderr.Bytes(), []byte(token)) {
			t.Fatal("session leaked")
		}
		raw := stdout
		if wantFailure {
			raw = stderr.Bytes()
		}
		var result map[string]any
		if e = json.Unmarshal(raw, &result); e != nil {
			t.Fatalf("invalid CLI result: %v %s", e, raw)
		}
		return result
	}
	run(true)
	if _, err = os.Stat(destination); !os.IsNotExist(err) {
		t.Fatal("interrupted download exposed output", err)
	}
	before, err := os.ReadFile(receipt)
	if err != nil {
		t.Fatal(err)
	}
	var selected struct {
		Selection struct {
			Version int `json:"version"`
		} `json:"selection"`
	}
	if err = json.Unmarshal(before, &selected); err != nil || selected.Selection.Version != 1 {
		t.Fatal("original version not retained", err)
	}
	if _, err = s.PutObjectVersion(context.Background(), viewer, obj.ID, 1, strings.NewReader("PUBLIC new version"), nil); err != nil {
		t.Fatal(err)
	}
	reopen := func() {
		t.Helper()
		mu.Lock()
		defer mu.Unlock()
		if e := s.Close(); e != nil {
			t.Fatal(e)
		}
		next, e := New(s.cfg)
		if e != nil {
			t.Fatal(e)
		}
		s = next
		handler = NewServerWithLimits(s, ServerLimits{MaxConcurrent: 16, RequestsPerMinute: 1000}).Handler()
	}
	reopen()
	result := run(false)
	if result["version"] != float64(1) || result["outcome"] != "VERIFIED" {
		t.Fatal(result)
	}
	body, err := os.ReadFile(destination)
	if err != nil || string(body) != "PUBLIC old version\x00" {
		t.Fatal("download drifted to current version", err)
	}
	if err = os.Remove(destination); err != nil {
		t.Fatal(err)
	}
	if _, err = s.RevokeGrant(viewer, obj.ID, grant.ID); err != nil {
		t.Fatal(err)
	}
	reopen()
	denied := run(true)
	if denied["status"] != float64(403) {
		t.Fatal("revoked grant admitted download", denied)
	}
	if _, err = os.Stat(destination); !os.IsNotExist(err) {
		t.Fatal("revocation published bytes", err)
	}
	for _, target := range targets {
		if target != "GET /api/v1/objects/"+obj.ID+"/content?version=1" {
			t.Fatal("recovery changed original target", target)
		}
	}
	if len(s.state.Versions[obj.ID]) != 2 {
		t.Fatal("download mutated object history")
	}
}
