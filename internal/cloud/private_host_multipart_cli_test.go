package cloud

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

func TestP04MultipartOriginalCLIActualHTTPCOLD(t *testing.T) {
	cfg := p04PrivateHostConfig(t)
	cfg.Cloud.WalletVerifier = acceptWallet{}
	cfg.Limits = ServerLimits{MaxConcurrent: 32, RequestsPerMinute: 10000}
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
	writeToken, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "PUBLIC_MPO_CLI_WRITE", []string{"files.write"}))
	if err != nil {
		t.Fatal(err)
	}
	readToken, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "PUBLIC_MPO_CLI_READ", []string{"files.read"}))
	if err != nil {
		t.Fatal(err)
	}
	otherEnvelope := testWalletEnvelope(t, s, "cloud", "PUBLIC_MPO_CLI_OTHER", []string{"files.write"})
	otherEnvelope.WalletApproval.Account = viewer
	challenge, err := s.CreateWalletChallenge(otherEnvelope.AuthorizationRequest, otherEnvelope.WalletApproval)
	if err != nil {
		t.Fatal(err)
	}
	otherEnvelope.GatewayCompletion.Challenge = challenge
	otherToken, _, err := s.CreateSession(context.Background(), otherEnvelope)
	if err != nil {
		t.Fatal(err)
	}
	handler, _ := h.Handler()
	var mu sync.RWMutex
	var puts atomic.Int32
	var partWrites atomic.Int32
	var completions atomic.Int32
	var missing atomic.Bool
	var unsupported atomic.Bool
	var stripRetiredFingerprint atomic.Bool
	var stripBoundProtocol atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.RLock()
		defer mu.RUnlock()
		if stripBoundProtocol.Load() && r.Method == http.MethodGet && r.URL.Path == "/api/v1/session" {
			record := httptest.NewRecorder()
			handler.ServeHTTP(record, r)
			for key, values := range record.Header() {
				for _, value := range values {
					w.Header().Add(key, value)
				}
			}
			var kept []string
			for _, v := range strings.Fields(w.Header().Get("X-Cloud-Object-Protocols")) {
				if v != "multipart-complete-bound-v1" {
					kept = append(kept, v)
				}
			}
			w.Header().Set("X-Cloud-Object-Protocols", strings.Join(kept, " "))
			w.WriteHeader(record.Code)
			_, _ = w.Write(record.Body.Bytes())
			return
		}
		if unsupported.Load() && r.Method == http.MethodGet && r.URL.Path == "/api/v1/session" {
			record := httptest.NewRecorder()
			handler.ServeHTTP(record, r)
			for key, values := range record.Header() {
				for _, value := range values {
					w.Header().Add(key, value)
				}
			}
			w.Header().Del("X-Cloud-Object-Protocols")
			w.WriteHeader(record.Code)
			_, _ = w.Write(record.Body.Bytes())
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/v1/multipart-operations/") {
			if r.Method == http.MethodGet && stripRetiredFingerprint.Load() {
				record := httptest.NewRecorder()
				handler.ServeHTTP(record, r)
				var body map[string]any
				if err := json.Unmarshal(record.Body.Bytes(), &body); err != nil {
					t.Error(err)
					w.WriteHeader(500)
					return
				}
				delete(body, "selectionFingerprint")
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(record.Code)
				_ = json.NewEncoder(w).Encode(body)
				return
			}
			if r.Method == http.MethodGet && missing.Load() {
				http.NotFound(w, r)
				return
			}
			if r.Method == http.MethodPut && puts.Add(1) == 1 {
				record := httptest.NewRecorder()
				handler.ServeHTTP(record, r)
				if record.Code != http.StatusOK {
					t.Error("original not accepted", record.Code, record.Body.String())
				}
				conn, _, e := w.(http.Hijacker).Hijack()
				if e != nil {
					t.Error(e)
					return
				}
				_ = conn.Close()
				return
			}
		}
		if strings.HasPrefix(r.URL.Path, "/api/v1/multipart/") && r.Method == http.MethodPut && strings.Contains(r.URL.Path, "/parts/") && partWrites.Add(1) == 1 {
			record := httptest.NewRecorder()
			handler.ServeHTTP(record, r)
			if record.Code != http.StatusOK {
				t.Error("original part not accepted", record.Code, record.Body.String())
			}
			conn, _, e := w.(http.Hijacker).Hijack()
			if e != nil {
				t.Error(e)
				return
			}
			_ = conn.Close()
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/v1/multipart/") && r.Method == http.MethodPut && (strings.Contains(r.URL.Path, "/completion-operations/") || strings.Contains(r.URL.Path, "/bound-completion-operations/")) && completions.Add(1) == 1 {
			record := httptest.NewRecorder()
			handler.ServeHTTP(record, r)
			if record.Code != http.StatusOK {
				t.Error("original completion not accepted", record.Code, record.Body.String())
			}
			conn, _, e := w.(http.Hijacker).Hijack()
			if e != nil {
				t.Error(e)
				return
			}
			_ = conn.Close()
			return
		}
		handler.ServeHTTP(w, r)
	}))
	defer srv.Close()
	root := t.TempDir()
	if err = os.Chmod(root, 0700); err != nil {
		t.Fatal(err)
	}
	node, err := exec.LookPath("node")
	if err != nil {
		t.Fatal(err)
	}
	script, _ := filepath.Abs("../../apps/cloud/client/multipart-cli.fixture.mjs")
	run := func(stage string) {
		t.Helper()
		input, _ := json.Marshal(map[string]string{"base": srv.URL + "/api/v1", "writeToken": writeToken, "readToken": readToken, "root": root, "stage": stage})
		cmd := exec.Command(node, script)
		cmd.Stdin = bytes.NewReader(input)
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		out, e := cmd.Output()
		if e != nil {
			t.Fatalf("CLI %s: %v %s", stage, e, stderr.String())
		}
		if !json.Valid(out) || strings.Contains(string(out), writeToken) || strings.Contains(string(out), readToken) {
			t.Fatal("bad output")
		}
	}
	run("lost")
	if puts.Load() != 1 {
		t.Fatal("first original not sent once", puts.Load())
	}
	missing.Store(true)
	run("missing")
	missing.Store(false)
	if puts.Load() != 1 {
		t.Fatal("404 replayed original")
	}
	reopen := func() {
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
	}
	reopen()
	run("cold")
	run("part-lost")
	reopen()
	run("part-cold")
	stripBoundProtocol.Store(true)
	run("completion-unsupported-bound")
	stripBoundProtocol.Store(false)
	run("completion-lost")
	reopen()
	run("completion-cold")
	run("completion-other")
	for id := range s.state.Objects {
		_, content, e := s.Content(owner, id, 0)
		if e != nil || string(content) != "x" {
			t.Fatal("cold completed content differs", e)
		}
	}
	run("denied")
	unsupported.Store(true)
	run("unsupported")
	unsupported.Store(false)
	run("concurrent")
	run("multi")
	reopen()
	stripRetiredFingerprint.Store(true)
	run("multi-no-fingerprint")
	stripRetiredFingerprint.Store(false)
	run("multi-retired")
	var multiID string
	for id, object := range s.state.Objects {
		if object.Name == "MULTI<&\u2028.bin" {
			multiID = id
		}
	}
	if multiID == "" {
		t.Fatal("multi-part object missing")
	}
	if _, content, e := s.Content(owner, multiID, 0); e != nil || string(content) != "xy" {
		t.Fatal("multi-part content differs", e)
	}
	if puts.Load() != 3 || partWrites.Load() != 3 || completions.Load() != 2 || len(s.state.MultipartUploads) != 1 || len(s.state.Objects) != 2 {
		t.Fatal("unexpected repeated operation", puts.Load(), partWrites.Load(), completions.Load(), len(s.state.MultipartUploads), len(s.state.Objects))
	}
	receipt, err := os.ReadFile(filepath.Join(root, "original.json"))
	if err != nil {
		t.Fatal(err)
	}
	var original struct {
		RequestID string `json:"requestID"`
		UploadID  string `json:"uploadID"`
	}
	if json.Unmarshal(receipt, &original) != nil || original.RequestID == "" || original.UploadID == "" {
		t.Fatal("private receipt lost identity")
	}
	req, err := http.NewRequest(http.MethodGet, srv.URL+"/api/v1/multipart-operations/"+original.RequestID, nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+otherToken)
	response, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	var other multipartOriginalObservation
	err = json.NewDecoder(response.Body).Decode(&other)
	response.Body.Close()
	if err != nil || response.StatusCode != http.StatusOK || other.Outcome != "UNKNOWN" || other.UploadID != "" {
		t.Fatal("other account observed original", response.StatusCode, other, err)
	}
	req, err = http.NewRequest(http.MethodPut, srv.URL+"/api/v1/multipart-operations/PUBLIC_DENIED_REQUEST_1234", strings.NewReader(`{"name":"PUBLIC.bin","expectedSize":1,"expectedHash":"2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881"}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+readToken)
	req.Header.Set("Content-Type", "application/json")
	response, err = srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusForbidden || len(s.state.MultipartUploads) != 1 {
		t.Fatal("read scope admitted mutation", response.StatusCode)
	}
	partReceipt, err := os.ReadFile(filepath.Join(root, "part.json"))
	if err != nil {
		t.Fatal(err)
	}
	var originalPart struct {
		RequestID string `json:"requestID"`
		Selection struct {
			ObjectID string `json:"objectId"`
		} `json:"selection"`
	}
	if json.Unmarshal(partReceipt, &originalPart) != nil || originalPart.RequestID == "" || originalPart.Selection.ObjectID != original.UploadID {
		t.Fatal("part receipt lost original identity")
	}
	paths := []string{"/api/v1/multipart-part-operations/" + originalPart.RequestID, "/api/v1/multipart/" + original.UploadID + "/completion"}
	for _, path := range paths {
		for _, tc := range []struct {
			token  string
			status int
		}{{readToken, http.StatusForbidden}, {otherToken, http.StatusOK}} {
			req, e := http.NewRequest(http.MethodGet, srv.URL+path, nil)
			if e != nil {
				t.Fatal(e)
			}
			req.Header.Set("Authorization", "Bearer "+tc.token)
			resp, e := srv.Client().Do(req)
			if e != nil {
				t.Fatal(e)
			}
			var value struct {
				Outcome   string          `json:"outcome"`
				ObjectID  string          `json:"objectId"`
				Selection json.RawMessage `json:"selection"`
			}
			_ = json.NewDecoder(resp.Body).Decode(&value)
			resp.Body.Close()
			if resp.StatusCode != tc.status || (tc.status == http.StatusOK && (value.Outcome != "UNKNOWN" || value.ObjectID != "" || len(value.Selection) != 0)) {
				t.Fatal("multipart observation widened", path, resp.StatusCode, value)
			}
		}
	}
	putsBeforeCancel := puts.Load()
	run("cancel-init")
	cancelBytes, err := os.ReadFile(filepath.Join(root, "cancel-init.json"))
	if err != nil {
		t.Fatal(err)
	}
	var canceled struct {
		UploadID string `json:"uploadID"`
	}
	if json.Unmarshal(cancelBytes, &canceled) != nil || canceled.UploadID == "" {
		t.Fatal("cancel original receipt missing")
	}
	request, err := http.NewRequest(http.MethodDelete, srv.URL+"/api/v1/multipart/"+canceled.UploadID, nil)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Authorization", "Bearer "+writeToken)
	resp, err := srv.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		t.Fatal("original cancel HTTP", resp.StatusCode)
	}
	reopen()
	run("cancel-observe")
	if puts.Load() != putsBeforeCancel+1 || partWrites.Load() != 3 || completions.Load() != 2 {
		t.Fatal("retired observations entered writes", puts.Load(), partWrites.Load(), completions.Load())
	}
	// Exercise actual numeric-only v1 completion, then observe it using a
	// simulated old-format private receipt derived from the real CLI receipts.
	run("legacy-init-part")
	initBytes, err := os.ReadFile(filepath.Join(root, "legacy-init.json"))
	if err != nil {
		t.Fatal(err)
	}
	partBytes, err := os.ReadFile(filepath.Join(root, "legacy-part.json"))
	if err != nil {
		t.Fatal(err)
	}
	var initReceipt, legacyPartReceipt map[string]any
	if json.Unmarshal(initBytes, &initReceipt) != nil || json.Unmarshal(partBytes, &legacyPartReceipt) != nil {
		t.Fatal("legacy fixture receipts")
	}
	initSelection, ok := initReceipt["selection"].(map[string]any)
	if !ok {
		t.Fatal("legacy initial selection")
	}
	uploadID, ok := initReceipt["uploadID"].(string)
	if !ok || uploadID == "" {
		t.Fatal("legacy upload identity")
	}
	const legacyRequest = "PUBLIC_LEGACY_COMPLETE_01"
	legacyHTTP, err := http.NewRequest(http.MethodPut, srv.URL+"/api/v1/multipart/"+uploadID+"/completion-operations/"+legacyRequest, strings.NewReader(`{"parts":[1]}`))
	if err != nil {
		t.Fatal(err)
	}
	legacyHTTP.Header.Set("Authorization", "Bearer "+writeToken)
	legacyHTTP.Header.Set("Content-Type", "application/json")
	legacyResponse, err := srv.Client().Do(legacyHTTP)
	if err != nil {
		t.Fatal(err)
	}
	_ = legacyResponse.Body.Close()
	if legacyResponse.StatusCode != http.StatusOK {
		t.Fatal("legacy HTTP completion", legacyResponse.StatusCode)
	}
	legacy := map[string]any{"schemaVersion": 1, "kind": "multipart-completion", "endpoint": srv.URL + "/api/v1", "account": owner, "product": "cloud", "requestID": legacyRequest, "state": "UNKNOWN", "selection": map[string]any{"uploadID": uploadID, "parentId": initSelection["parentId"], "expectedSize": initSelection["expectedSize"], "expectedHash": initSelection["expectedHash"], "parts": []any{map[string]any{"number": 1, "requestID": legacyPartReceipt["requestID"], "selection": legacyPartReceipt["selection"]}}}}
	legacyRaw, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(root, "legacy-complete.json"), legacyRaw, 0600); err != nil {
		t.Fatal(err)
	}
	reopen()
	run("legacy-observe")
	legacyCompletions := completions.Load()
	run("legacy-prepared-hold")
	if completions.Load() != legacyCompletions {
		t.Fatal("old PREPARED receipt entered completion")
	}
	run("replace-init-parts")
	replaceRaw, err := os.ReadFile(filepath.Join(root, "replace-init.json"))
	if err != nil {
		t.Fatal(err)
	}
	var replaceInit struct {
		UploadID string `json:"uploadID"`
	}
	if json.Unmarshal(replaceRaw, &replaceInit) != nil || replaceInit.UploadID == "" {
		t.Fatal("replacement upload identity")
	}
	for i, part := range [][]byte{[]byte("A"), []byte("BCD")} {
		r, e := http.NewRequest(http.MethodPut, fmt.Sprintf("%s/api/v1/multipart/%s/parts/%d", srv.URL, replaceInit.UploadID, i+1), bytes.NewReader(part))
		if e != nil {
			t.Fatal(e)
		}
		r.Header.Set("Authorization", "Bearer "+writeToken)
		r.Header.Set("X-Content-SHA256", hashBytes(part))
		resp, e := srv.Client().Do(r)
		if e != nil {
			t.Fatal(e)
		}
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatal("replacement part", resp.StatusCode)
		}
	}
	beforeReplace := completions.Load()
	run("replace-complete")
	if completions.Load() != beforeReplace+1 {
		t.Fatal("rejected original was replayed", completions.Load())
	}
	current, err := s.GetMultipart(owner, replaceInit.UploadID)
	if err != nil || current.Status != "active" {
		t.Fatal("replaced parts entered completion", current.Status, err)
	}

}
