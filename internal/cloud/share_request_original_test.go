package cloud

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestP04OriginalShareRequestCLIHTTP(t *testing.T) {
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
	obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	_, linkToken, err := s.CreateLink(owner, obj.ID, "viewer", time.Now().Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	envelope := testWalletEnvelope(t, s, "cloud", "PUBLIC_SHARE_REQUEST", []string{"files.read"})
	envelope.WalletApproval.Account = viewer
	challenge, err := s.CreateWalletChallenge(envelope.AuthorizationRequest, envelope.WalletApproval)
	if err != nil {
		t.Fatal(err)
	}
	envelope.GatewayCompletion.Challenge = challenge
	token, _, err := s.CreateSession(context.Background(), envelope)
	if err != nil {
		t.Fatal(err)
	}
	handler, _ := h.Handler()
	var mu sync.RWMutex
	var puts atomic.Int32
	var missing atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.RLock()
		defer mu.RUnlock()
		if strings.HasPrefix(r.URL.Path, "/api/v1/share-request-operations/") {
			if r.Method == http.MethodGet && missing.Load() {
				http.NotFound(w, r)
				return
			}
			if r.Method == http.MethodPut && puts.Add(1) == 1 {
				rec := httptest.NewRecorder()
				handler.ServeHTTP(rec, r)
				if rec.Code != 200 {
					t.Errorf("original HTTP %d %s", rec.Code, rec.Body.String())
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
		handler.ServeHTTP(w, r)
	}))
	defer server.Close()
	dir := t.TempDir()
	if err = os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	capFile := filepath.Join(dir, "cap.json")
	receipt := filepath.Join(dir, "request.json")
	data, _ := json.Marshal(map[string]any{"schemaVersion": 1, "endpoint": server.URL + "/api/v1", "objectID": obj.ID, "token": linkToken})
	if err = os.WriteFile(capFile, data, 0600); err != nil {
		t.Fatal(err)
	}
	node, err := exec.LookPath("node")
	if err != nil {
		t.Fatal(err)
	}
	script, _ := filepath.Abs("../../apps/cloud/client/cloud.mjs")
	run := func(args ...string) ([]byte, error) {
		cmd := exec.Command(node, append([]string{script}, args...)...)
		cmd.Env = append(os.Environ(), "YNX_CLOUD_API="+server.URL+"/api/v1", "YNX_CLOUD_TOKEN="+token, "YNX_CLOUD_LOCAL_HTTP=1")
		var out bytes.Buffer
		cmd.Stdout = &out
		cmd.Stderr = &out
		e := cmd.Run()
		if strings.Contains(out.String(), token) || strings.Contains(out.String(), linkToken) {
			t.Fatal("credential appeared in CLI output")
		}
		return out.Bytes(), e
	}
	if out, e := run("share-request-original", obj.ID, capFile, receipt); e == nil || !bytes.Contains(out, []byte("UNKNOWN")) {
		t.Fatal("lost reply", string(out), e)
	}
	if puts.Load() != 1 {
		t.Fatal("expected one request")
	}
	missing.Store(true)
	if out, e := run("share-request-observe", receipt); e == nil || !bytes.Contains(out, []byte("UNKNOWN")) {
		t.Fatal("missing original", string(out), e)
	}
	missing.Store(false)
	mu.Lock()
	p04ClosePrivateHost(t, h)
	h = nil
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		mu.Unlock()
		t.Fatal(err)
	}
	handler, _ = h.Handler()
	mu.Unlock()
	if out, e := run("share-request-original", obj.ID, capFile, receipt); e != nil || !bytes.Contains(out, []byte("COMMITTED")) {
		t.Fatal("cold original", string(out), e)
	}
	if puts.Load() != 1 {
		t.Fatal("original resent", puts.Load())
	}
	s, _ = h.Service()
	requests, err := s.AccessRequests(owner, obj.ID)
	if err != nil || len(requests) != 1 || requests[0].Requester != viewer {
		t.Fatal("original request not retained", len(requests), err)
	}
	receiptBytes, e := os.ReadFile(receipt)
	if e != nil || bytes.Contains(receiptBytes, []byte(linkToken)) || bytes.Contains(receiptBytes, []byte(token)) {
		t.Fatal("receipt contains credential", e)
	}
	badBody, _ := json.Marshal(shareRequestInput{ObjectID: obj.ID, Token: "PUBLIC_INVALID", Role: "viewer", Message: "PUBLIC"})
	for _, test := range []struct {
		auth string
		want int
	}{{"", 401}, {token, 403}} {
		r := httptest.NewRequest(http.MethodPut, "/api/v1/share-request-operations/PUBLIC_BAD_PROOF_0001", bytes.NewReader(badBody))
		if test.auth != "" {
			r.Header.Set("Authorization", "Bearer "+test.auth)
		}
		r.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, r)
		if rec.Code != test.want {
			t.Fatal("HTTP proof/session boundary", rec.Code, test.want)
		}
	}
	writeOnlyEnvelope := testWalletEnvelope(t, s, "cloud", "PUBLIC_SHARE_WRITE_ONLY", []string{"files.write"})
	writeOnlyEnvelope.WalletApproval.Account = viewer
	challenge, err = s.CreateWalletChallenge(writeOnlyEnvelope.AuthorizationRequest, writeOnlyEnvelope.WalletApproval)
	if err != nil {
		t.Fatal(err)
	}
	writeOnlyEnvelope.GatewayCompletion.Challenge = challenge
	writeOnly, _, err := s.CreateSession(context.Background(), writeOnlyEnvelope)
	if err != nil {
		t.Fatal(err)
	}
	scoped := httptest.NewRequest(http.MethodGet, "/api/v1/share-request-operations/PUBLIC_SCOPE_REQUEST_001", nil)
	scoped.Header.Set("Authorization", "Bearer "+writeOnly)
	denied := httptest.NewRecorder()
	handler.ServeHTTP(denied, scoped)
	if denied.Code != 403 {
		t.Fatal("wrong scope observed", denied.Code)
	}
	if err = s.RevokeSession(token); err != nil {
		t.Fatal(err)
	}
	if out, e := run("share-request-observe", receipt); e == nil || bytes.Contains(out, []byte("COMMITTED")) {
		t.Fatal("revoked session observed", string(out), e)
	}
	if puts.Load() != 1 {
		t.Fatal("session revocation resent request")
	}
}

func TestP04OriginalShareRequestBindingAndFence(t *testing.T) {
	cfg := p04PrivateHostConfig(t)
	h, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer p04ClosePrivateHost(t, h)
	s, _ := h.Service()
	one, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC_ONE", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	two, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC_TWO", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	link, token, err := s.CreateLink(owner, one.ID, "viewer", time.Now().Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	input := shareRequestInput{ObjectID: two.ID, Token: token, Role: "viewer", Message: "PUBLIC"}
	if _, err = s.createOriginalShareRequest(viewer, "cloud", "PUBLIC_BAD_OBJECT_0001", input); err != ErrDenied {
		t.Fatal("cross-object accepted", err)
	}
	input.ObjectID = one.ID
	input.Token = "PUBLIC_BAD_TOKEN"
	if _, err = s.createOriginalShareRequest(viewer, "cloud", "PUBLIC_BAD_TOKEN_00001", input); err != ErrDenied {
		t.Fatal("bad token accepted", err)
	}
	input.Token = token
	const original = "PUBLIC_ORIGINAL_REQUEST_0001"
	var wg sync.WaitGroup
	results := make(chan shareRequestObservation, 8)
	errors := make(chan error, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			v, e := s.createOriginalShareRequest(viewer, "cloud", original, input)
			results <- v
			errors <- e
		}()
	}
	wg.Wait()
	close(results)
	close(errors)
	for e := range errors {
		if e != nil {
			t.Fatal("concurrent original", e)
		}
	}
	var id string
	for v := range results {
		if id == "" {
			id = v.AccessRequestID
		}
		if v.Outcome != "COMMITTED" || v.AccessRequestID != id {
			t.Fatal("different original")
		}
	}
	wrong, err := s.observeOriginalShareRequest(owner, "cloud", original)
	if err != nil || wrong.Outcome != "UNKNOWN" {
		t.Fatal("other actor observed", wrong, err)
	}
	input.Message = "DIFFERENT"
	if _, err = s.createOriginalShareRequest(viewer, "cloud", original, input); err != errObjectOperationConflict {
		t.Fatal("changed input accepted", err)
	}
	input.Message = "PUBLIC"
	oldNow := s.cfg.Now
	s.cfg.Now = func() time.Time { return link.ExpiresAt.Add(time.Second) }
	if _, err = s.createOriginalShareRequest(viewer, "cloud", "PUBLIC_EXPIRED_REQUEST_1", input); err != ErrDenied {
		t.Fatal("expired capability accepted", err)
	}
	s.cfg.Now = oldNow
	if _, err = s.RevokeLink(owner, one.ID, link.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = s.createOriginalShareRequest(viewer, "cloud", "PUBLIC_REVOKED_REQUEST_1", input); err != ErrDenied {
		t.Fatal("revoked capability accepted", err)
	}
	observed, err := s.observeOriginalShareRequest(viewer, "cloud", original)
	if err != nil || observed.AccessRequestID != id {
		t.Fatal("historical request lost", observed, err)
	}
	requests, err := s.AccessRequests(owner, one.ID)
	if err != nil || len(requests) != 1 {
		t.Fatal("unexpected writes", len(requests), err)
	}
}

func TestP04OriginalShareRequestUnknownCold(t *testing.T) {
	cfg := p04PrivateHostConfig(t)
	h, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ := h.Service()
	obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	_, token, err := s.CreateLink(owner, obj.ID, "viewer", time.Now().Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC original request directory sync failure") }
	input := shareRequestInput{ObjectID: obj.ID, Token: token, Role: "viewer", Message: "PUBLIC"}
	const key = "PUBLIC_UNKNOWN_REQUEST_0001"
	_, err = s.createOriginalShareRequest(viewer, "cloud", key, input)
	if !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("original not UNKNOWN", err)
	}
	if v, e := s.observeOriginalShareRequest(viewer, "cloud", key); e != nil || v.Outcome != "UNKNOWN" {
		t.Fatal("candidate observed", v, e)
	}
	p04ClosePrivateHost(t, h)
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer p04ClosePrivateHost(t, h)
	s, _ = h.Service()
	if v, e := s.observeOriginalShareRequest(viewer, "cloud", key); e != nil || v.Outcome != "UNKNOWN" {
		t.Fatal("cold candidate observed", v, e)
	}
	if _, e := s.createOriginalShareRequest(viewer, "cloud", key, input); !errors.Is(e, errObjectCommitUnknown) {
		t.Fatal("unknown resent", e)
	}
	v, e := s.ReconcileObjectCommit(context.Background())
	if e != nil || v.Outcome != "COMMITTED" {
		t.Fatal("reconcile", v, e)
	}
	original, e := s.observeOriginalShareRequest(viewer, "cloud", key)
	if e != nil || original.Outcome != "COMMITTED" {
		t.Fatal("reconciled original", original, e)
	}
	requests, e := s.AccessRequests(owner, obj.ID)
	if e != nil || len(requests) != 1 || requests[0].ID != original.AccessRequestID {
		t.Fatal("original not retained", len(requests), e)
	}
}

func TestP04OriginalShareRequestLegacySlotRollback(t *testing.T) {
	if dir := os.Getenv("P04_SHARE_LOCK_CHILD_DIR"); dir != "" {
		candidate, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
		if candidate != nil {
			_ = candidate.Close()
			t.Fatal("second process acquired live owner")
		}
		if !errors.Is(err, errCloudStateWriterBusy) {
			t.Fatal("unexpected second process result", err)
		}
		return
	}
	cfg := p04PrivateHostConfig(t)
	h, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ := h.Service()
	obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	_, token, err := s.CreateLink(owner, obj.ID, "viewer", time.Now().Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	const requestID = "PUBLIC_LEGACY_SLOT_REQUEST_01"
	input := shareRequestInput{ObjectID: obj.ID, Token: token, Role: "viewer", Message: "PUBLIC"}
	result, err := s.createOriginalShareRequest(viewer, "cloud", requestID, input)
	if err != nil {
		t.Fatal(err)
	}
	key := objectOperationKey(viewer, "cloud", requestID)
	op := s.state.ObjectOperations[key]
	if op.GrantID != result.AccessRequestID || op.AccessRequestID != "" {
		t.Fatal("new snapshot did not use prior slot")
	}
	// A prior parser's operation schema retains grantId; do not mistake it for
	// a grant outside the explicit share.request fingerprint namespace.
	raw, err := os.ReadFile(cfg.Cloud.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	var prior struct {
		ObjectOperations map[string]struct {
			Fingerprint string `json:"fingerprint"`
			ObjectID    string `json:"objectId"`
			GrantID     string `json:"grantId"`
		} `json:"objectOperations"`
	}
	if err = json.Unmarshal(raw, &prior); err != nil {
		t.Fatal(err)
	}
	if v := prior.ObjectOperations[key]; v.GrantID != result.AccessRequestID || v.ObjectID != obj.ID || !strings.HasPrefix(v.Fingerprint, shareRequestPrefix) {
		t.Fatal("prior fields did not retain request")
	}
	op.AccessRequestID = op.GrantID
	op.GrantID = ""
	s.state.ObjectOperations[key] = op
	if got, e := s.observeOriginalShareRequest(viewer, "cloud", requestID); e != nil || got.AccessRequestID != result.AccessRequestID {
		t.Fatal("first candidate unreadable", got, e)
	}
	op.GrantID = "access_conflicting"
	s.state.ObjectOperations[key] = op
	if got, e := s.observeOriginalShareRequest(viewer, "cloud", requestID); e != nil || got.Outcome != "UNKNOWN" {
		t.Fatal("conflicting slots accepted", got, e)
	}
	op.GrantID = result.AccessRequestID
	op.AccessRequestID = ""
	s.state.ObjectOperations[key] = op
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	child := exec.Command(exe, "-test.run=^TestP04OriginalShareRequestLegacySlotRollback$")
	child.Env = append(os.Environ(), "P04_SHARE_LOCK_CHILD_DIR="+filepath.Dir(cfg.Cloud.StatePath))
	if out, e := child.CombinedOutput(); e != nil {
		t.Fatal("independent process owner", string(out), e)
	}
	dest := filepath.Join(filepath.Dir(cfg.Cloud.StatePath), "rollback-v1.json")
	if e := RollbackStateToV1(cfg.Cloud.StatePath, dest); !errors.Is(e, errCloudStateWriterBusy) {
		t.Fatal("live rollback did not share owner", e)
	}
	p04ClosePrivateHost(t, h)
	if e := RollbackStateToV1(cfg.Cloud.StatePath, dest); e == nil || !strings.Contains(e.Error(), "legacy schema cannot retain original object operations") {
		t.Fatal("lossy rollback accepted", e)
	}
	if _, e := os.Lstat(dest); !errors.Is(e, os.ErrNotExist) {
		t.Fatal("rollback wrote destination", e)
	}
	after, e := os.ReadFile(cfg.Cloud.StatePath)
	if e != nil || !bytes.Equal(raw, after) {
		t.Fatal("rollback changed original", e)
	}
	h, e = OpenOriginalPrivateHost(context.Background(), cfg)
	if e != nil {
		t.Fatal(e)
	}
	defer p04ClosePrivateHost(t, h)
	s, _ = h.Service()
	if got, e := s.observeOriginalShareRequest(viewer, "cloud", requestID); e != nil || got.Outcome != "COMMITTED" || got.AccessRequestID != result.AccessRequestID {
		t.Fatal("cold original changed", got, e)
	}
}
