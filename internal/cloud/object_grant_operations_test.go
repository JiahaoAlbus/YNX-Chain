package cloud

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestP04OriginalGrantAppendConcurrentAndConflict(t *testing.T) {
	s := p04Service(t)
	defer s.Close()
	obj := p04File(t, s, p04Owner)
	expires := s.cfg.Now().Add(time.Hour).UTC()
	legacy, err := s.Grant(p04Owner, obj.ID, p04Other, "viewer", nil)
	if err != nil {
		t.Fatal(err)
	}
	const id = "PUBLIC_grant_original_001"
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := s.grantOnceInProduct(context.Background(), p04Owner, "cloud", obj.ID, id, p04Other, "editor", &expires); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	view, err := s.GetObjectOperation(p04Owner, "cloud", id)
	if err != nil || view.Outcome != "COMMITTED" || view.GrantID == "" || view.Selection == nil || view.Selection.Action != "grant-create" || view.Selection.Role != "editor" || view.Selection.ExpiresAt != expires.Format(time.RFC3339Nano) || view.Selection.TargetSHA256 != objectAccessTargetBinding(p04Other) {
		t.Fatal(view, err)
	}
	got := s.state.Grants[view.GrantID]
	if len(s.state.Grants) != 2 || got.Principal != p04Other || got.Role != "editor" || got.ExpiresAt == nil || !got.ExpiresAt.Equal(expires) || s.state.Grants[legacy.ID].RevokedAt != nil {
		t.Fatal("grant did not preserve legacy append semantics", got)
	}
	if err = s.grantOnceInProduct(context.Background(), p04Owner, "cloud", obj.ID, id, p04Other, "viewer", &expires); !errors.Is(err, errObjectOperationConflict) {
		t.Fatal("role reuse", err)
	}
	if err = s.grantOnceInProduct(context.Background(), p04Owner, "cloud", obj.ID, id, p04Other, "editor", nil); !errors.Is(err, errObjectOperationConflict) {
		t.Fatal("expiry reuse", err)
	}
	if err = s.grantOnceInProduct(context.Background(), p04Owner, "cloud", obj.ID, id, "ynx1publiccloudowner000000000003", "editor", &expires); !errors.Is(err, errObjectOperationConflict) {
		t.Fatal("target reuse", err)
	}
	if err = s.grantOnceInProduct(context.Background(), p04Owner, "docs", obj.ID, "PUBLIC_grant_wrong_product", p04Other, "viewer", nil); err == nil {
		t.Fatal("cross-product grant admitted")
	}
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if err = s.grantOnceInProduct(cancelled, p04Owner, "cloud", obj.ID, "PUBLIC_grant_cancelled_001", p04Other, "viewer", nil); !errors.Is(err, context.Canceled) {
		t.Fatal("cancelled grant admitted", err)
	}
	if _, err = s.RevokeGrant(p04Owner, obj.ID, view.GrantID); err != nil {
		t.Fatal(err)
	}
	if err = s.grantOnceInProduct(context.Background(), p04Owner, "cloud", obj.ID, id, p04Other, "editor", &expires); err != nil {
		t.Fatal(err)
	}
	if s.state.Grants[view.GrantID].RevokedAt == nil || len(s.state.Grants) != 2 {
		t.Fatal("observing original restored a revoked grant")
	}
	if err = s.grantOnceInProduct(context.Background(), p04Other, "cloud", obj.ID, "PUBLIC_grant_foreign_001", p04Owner, "editor", nil); !errors.Is(err, ErrDenied) {
		t.Fatal("nonowner granted", err)
	}
	raw, _ := json.Marshal(s.state.ObjectOperations)
	if strings.Contains(string(raw), p04Other) {
		t.Fatal("original selection retained plaintext target")
	}
}

func TestP04OriginalGrantRejectsLossySchemaRollback(t *testing.T) {
	s := p04Service(t)
	obj := p04File(t, s, p04Owner)
	if err := s.grantOnceInProduct(context.Background(), p04Owner, "cloud", obj.ID, "PUBLIC_grant_rollback_001", p04Other, "viewer", nil); err != nil {
		t.Fatal(err)
	}
	path := s.cfg.StatePath
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(t.TempDir(), "legacy.json")
	if err := RollbackStateToV1(path, dest); err == nil || !strings.Contains(err.Error(), "legacy schema cannot retain original object operations") {
		t.Fatal("lossy rollback admitted", err)
	}
	if _, err := os.Stat(dest); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("failed rollback wrote output", err)
	}
	reopened, err := New(Config{StatePath: path, ObjectDir: filepath.Join(filepath.Dir(path), "objects")})
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	view, err := reopened.GetObjectOperation(p04Owner, "cloud", "PUBLIC_grant_rollback_001")
	if err != nil || view.Outcome != "COMMITTED" || view.GrantID == "" || len(reopened.state.Grants) != 1 {
		t.Fatal("rollback changed original", view, err)
	}
}

func TestP04OriginalGrantBeforeRenameFailureRollsBackBoth(t *testing.T) {
	s := p04Service(t)
	defer s.Close()
	obj := p04File(t, s, p04Owner)
	before, err := os.ReadFile(s.cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Dir(s.cfg.StatePath)
	if err = os.Chmod(dir, 0500); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(dir, 0700)
	err = s.grantOnceInProduct(context.Background(), p04Owner, "cloud", obj.ID, "PUBLIC_grant_write_failure", p04Other, "editor", nil)
	if err == nil || errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("expected definite pre-rename failure", err)
	}
	if len(s.state.Grants) != 0 || len(s.state.ObjectOperations) != 0 {
		t.Fatal("failed publication retained one half")
	}
	after, err := os.ReadFile(s.cfg.StatePath)
	if err != nil || string(before) != string(after) {
		t.Fatal("failed publication changed durable snapshot", err)
	}
}

func TestP04OriginalGrantHTTPColdAndUnknown(t *testing.T) {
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
	server, _ := h.Server()
	obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC_grant", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	e := testWalletEnvelope(t, s, "cloud", "PUBLIC_GRANT_MANAGER", []string{"permissions.manage"})
	token, _, err := s.CreateSession(context.Background(), e)
	if err != nil {
		t.Fatal(err)
	}
	e = testWalletEnvelope(t, s, "cloud", "PUBLIC_GRANT_READER", []string{"files.write"})
	readToken, _, err := s.CreateSession(context.Background(), e)
	if err != nil {
		t.Fatal(err)
	}
	const requestID = "PUBLIC_grant_cold_0001"
	request := func(method, path, body, auth string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+auth)
		w := httptest.NewRecorder()
		server.Handler().ServeHTTP(w, r)
		return w
	}
	path := "/api/v1/objects/" + obj.ID + "/grant-operations/" + requestID
	lookup := "/api/v1/object-operations/" + requestID
	body := `{"principal":"` + viewer + `","role":"editor","expiresAt":null}`
	if w := request("PUT", path, body, readToken); w.Code != 403 {
		t.Fatal("write scope created grant", w.Code, w.Body.String())
	}
	if w := request("PUT", path, body, token); w.Code != 200 || !strings.Contains(w.Body.String(), `"grantId":"grant_`) {
		t.Fatal(w.Code, w.Body.String())
	} // response is deliberately discarded by the caller
	if w := request("GET", lookup, "", readToken); w.Code != 403 {
		t.Fatal("write scope observed ACL", w.Code, w.Body.String())
	}
	p04ClosePrivateHost(t, h)
	h = nil
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ = h.Service()
	server, _ = h.Server()
	if w := request("GET", lookup, "", token); w.Code != 200 || !strings.Contains(w.Body.String(), `"role":"editor"`) || !strings.Contains(w.Body.String(), `"grantId":"grant_`) {
		t.Fatal("cold original lookup", w.Code, w.Body.String())
	}
	if len(s.state.Grants) != 1 {
		t.Fatal("lost reply created more than one grant")
	}
	unknownID := "PUBLIC_grant_unknown_001"
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC grant sync fault") }
	if err = s.grantOnceInProduct(context.Background(), owner, "cloud", obj.ID, unknownID, viewer, "viewer", nil); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("missing UNKNOWN", err)
	}
	unknownLookup := "/api/v1/object-operations/" + unknownID
	if w := request("GET", unknownLookup, "", token); w.Code != 200 || !strings.Contains(w.Body.String(), `"UNKNOWN"`) {
		t.Fatal("hot UNKNOWN", w.Code, w.Body.String())
	}
	p04ClosePrivateHost(t, h)
	h = nil
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ = h.Service()
	server, _ = h.Server()
	if w := request("GET", unknownLookup, "", token); w.Code != 200 || !strings.Contains(w.Body.String(), `"UNKNOWN"`) {
		t.Fatal("cold UNKNOWN", w.Code, w.Body.String())
	}
	if _, err = s.ReconcileObjectCommit(context.Background()); err != nil {
		t.Fatal(err)
	}
	if w := request("GET", unknownLookup, "", token); w.Code != 200 || !strings.Contains(w.Body.String(), `"grantId":"grant_`) {
		t.Fatal("reconciled original", w.Code, w.Body.String())
	}
	if len(s.state.Grants) != 2 {
		t.Fatal("reconciliation replayed grant")
	}
}

func TestP04OriginalGrantLostHTTPResponseSameOperation(t *testing.T) {
	cfg := p04PrivateHostConfig(t)
	cfg.Cloud.WalletVerifier = acceptWallet{}
	h, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer p04ClosePrivateHost(t, h)
	s, _ := h.Service()
	server, _ := h.Server()
	obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC_lost", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	e := testWalletEnvelope(t, s, "cloud", "PUBLIC_GRANT_LOST", []string{"permissions.manage"})
	token, _, err := s.CreateSession(context.Background(), e)
	if err != nil {
		t.Fatal(err)
	}
	const requestID = "PUBLIC_grant_lost_00001"
	path := "/api/v1/objects/" + obj.ID + "/grant-operations/" + requestID
	actual := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "PUT" && r.URL.Path == path {
			recorder := httptest.NewRecorder()
			server.Handler().ServeHTTP(recorder, r)
			conn, _, hijackErr := w.(http.Hijacker).Hijack()
			if hijackErr == nil {
				_ = conn.Close()
			}
			return
		}
		server.Handler().ServeHTTP(w, r)
	}))
	defer actual.Close()
	req, err := http.NewRequest("PUT", actual.URL+path, strings.NewReader(`{"principal":"`+viewer+`","role":"editor","expiresAt":null}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	if response, err := actual.Client().Do(req); err == nil {
		response.Body.Close()
		t.Fatal("response unexpectedly delivered")
	}
	get, _ := http.NewRequest("GET", actual.URL+"/api/v1/object-operations/"+requestID, nil)
	get.Header.Set("Authorization", "Bearer "+token)
	response, err := actual.Client().Do(get)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var observed ObjectOperationObservation
	if err = json.NewDecoder(response.Body).Decode(&observed); err != nil || response.StatusCode != 200 || observed.Outcome != "COMMITTED" || observed.GrantID == "" || observed.Selection == nil || observed.Selection.Role != "editor" {
		t.Fatal(observed, err)
	}
	if len(s.state.Grants) != 1 {
		t.Fatal("lost response produced multiple grants")
	}
}
