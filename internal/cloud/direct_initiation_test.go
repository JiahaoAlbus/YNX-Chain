package cloud

import (
	"bytes"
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
)

func TestP04DirectInitiationNotAdvertisedWithoutExclusiveOwner(t *testing.T) {
	s, p, _, _ := directOnceFixture(t)
	server := NewServer(s)
	w := httptest.NewRecorder()
	server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/v1/session", nil))
	if strings.Contains(w.Header().Get("X-Cloud-Object-Protocols"), "direct-init-once-v1") {
		t.Fatal("unqualified capability advertised")
	}
	w = httptest.NewRecorder()
	server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/api/v1/direct-init-operations/"+directRequest, nil))
	if w.Code == http.StatusCreated || p.count() != 0 {
		t.Fatal("unqualified initiation admitted")
	}
}

type countedDirectStore struct {
	directTestStore
	mu      sync.Mutex
	calls   int
	started chan struct{}
	release chan struct{}
	fail    bool
}

func TestP04DirectInitiationHTTPExactRequestAndOwner(t *testing.T) {
	s, p, _, body := directOnceFixture(t)
	server := &Server{service: s}
	payload, _ := json.Marshal(map[string]any{"name": "PUBLIC.bin", "expectedSize": len(body), "expectedHash": hashBytes(body)})
	request := func() *http.Request {
		r := httptest.NewRequest(http.MethodPost, "/api/v1/direct-init-operations/"+directRequest, bytes.NewReader(payload))
		r.SetPathValue("request", directRequest)
		r.Header.Set("Idempotency-Key", directRequest)
		return r
	}
	session := Session{Account: p04Owner, Product: "cloud", Scopes: []string{"files.write"}}
	w := httptest.NewRecorder()
	server.initiateDirectUpload(w, request(), session)
	if w.Code != http.StatusServiceUnavailable || p.count() != 0 {
		t.Fatalf("unqualified init status %d: %s", w.Code, w.Body.String())
	}
	// Seed the original operation through the unexported candidate in this
	// isolated test so readback and owner controls remain independently tested.
	_, _, err := s.initiateDirectUploadOnce(context.Background(), p04Owner, directRequest, CreateObjectRequest{Product: "cloud", Kind: KindFile, Name: "PUBLIC.bin"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	w = httptest.NewRecorder()
	server.initiateDirectUpload(w, request(), session)
	if w.Code != http.StatusServiceUnavailable || p.count() != 1 {
		t.Fatalf("duplicate status %d, provider calls %d", w.Code, p.count())
	}
	get := httptest.NewRequest(http.MethodGet, "/api/v1/direct-init-operations/"+directRequest, nil)
	get.SetPathValue("request", directRequest)
	w = httptest.NewRecorder()
	server.getDirectInitiation(w, get, session)
	var observation DirectInitiationObservation
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &observation) != nil || observation.RequestID != directRequest || observation.Outcome != "INITIATED" || observation.UploadID == "" {
		t.Fatalf("observation %d %#v", w.Code, observation)
	}
	w = httptest.NewRecorder()
	server.getDirectInitiation(w, get, Session{Account: p04Other, Product: "cloud", Scopes: []string{"files.write"}})
	if w.Code != http.StatusNotFound {
		t.Fatalf("cross owner %d", w.Code)
	}
	w = httptest.NewRecorder()
	server.getDirectInitiation(w, get, Session{Account: p04Owner, Product: "cloud", Scopes: []string{"files.read"}})
	if w.Code != http.StatusForbidden {
		t.Fatalf("missing scope %d", w.Code)
	}
	bad := request()
	bad.Header.Set("Idempotency-Key", "OTHER_DIRECT_REQUEST_000001")
	w = httptest.NewRecorder()
	server.initiateDirectUpload(w, bad, session)
	if w.Code != http.StatusBadRequest || p.count() != 1 {
		t.Fatalf("conflicting identity: %d", w.Code)
	}
}

func (p *countedDirectStore) Presign(ctx context.Context, in DirectUploadRequest) (DirectUploadPlan, error) {
	p.mu.Lock()
	p.calls++
	p.mu.Unlock()
	if p.started != nil {
		close(p.started)
		<-p.release
	}
	if p.fail {
		return DirectUploadPlan{}, errors.New("PUBLIC provider response lost")
	}
	return p.directTestStore.Presign(ctx, in)
}
func (p *countedDirectStore) count() int { p.mu.Lock(); defer p.mu.Unlock(); return p.calls }
func directOnceFixture(t *testing.T) (*Service, *countedDirectStore, CreateObjectRequest, []byte) {
	t.Helper()
	dir := t.TempDir()
	body := []byte("PUBLIC direct initiation")
	p := &countedDirectStore{directTestStore: directTestStore{LocalObjectStore: LocalObjectStore{Root: filepath.Join(dir, "objects")}, Body: body}}
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: p.Root, ObjectStore: p, QuotaBytes: 1 << 20})
	if err != nil {
		t.Fatal(err)
	}
	return s, p, CreateObjectRequest{Product: "cloud", Kind: KindFile, Name: "PUBLIC.bin"}, body
}

const directRequest = "PUBLIC_DIRECT_OPERATION_000001"

func TestP04DirectInitiationOnceConcurrentRestart(t *testing.T) {
	s, p, req, body := directOnceFixture(t)
	p.started = make(chan struct{})
	p.release = make(chan struct{})
	type response struct {
		u   DirectUpload
		err error
	}
	result := make(chan response, 1)
	go func() {
		u, _, err := s.initiateDirectUploadOnce(context.Background(), p04Owner, directRequest, req, int64(len(body)), hashBytes(body))
		result <- response{u, err}
	}()
	<-p.started
	if _, _, err := s.initiateDirectUploadOnce(context.Background(), p04Owner, directRequest, req, int64(len(body)), hashBytes(body)); !errors.Is(err, errDirectInitiationHeld) {
		t.Fatalf("concurrent original: %v", err)
	}
	obs, err := s.GetDirectInitiation(p04Owner, directRequest)
	if err != nil || obs.Outcome != "UNKNOWN" || obs.UploadID != "" {
		t.Fatalf("presign in flight: %#v %v", obs, err)
	}
	close(p.release)
	first := <-result
	if first.err != nil {
		t.Fatal(first.err)
	}
	if p.count() != 1 {
		t.Fatal("provider entered more than once")
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(s.cfg)
	if err != nil {
		t.Fatal(err)
	}
	obs, err = reopened.GetDirectInitiation(p04Owner, directRequest)
	if err != nil || obs.Outcome != "INITIATED" || obs.UploadID != first.u.ID {
		t.Fatalf("original after restart: %#v %v", obs, err)
	}
	if _, err = reopened.GetDirectInitiation(p04Other, directRequest); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross account: %v", err)
	}
	if _, _, err = reopened.initiateDirectUploadOnce(context.Background(), p04Owner, directRequest, req, int64(len(body)), hashBytes(body)); !errors.Is(err, errDirectInitiationHeld) || p.count() != 1 {
		t.Fatalf("original replay: %v", err)
	}
	req.Name = "different"
	if _, _, err = reopened.initiateDirectUploadOnce(context.Background(), p04Owner, directRequest, req, int64(len(body)), hashBytes(body)); !errors.Is(err, errObjectOperationConflict) || p.count() != 1 {
		t.Fatalf("changed input: %v", err)
	}
	if err = reopened.Close(); err != nil {
		t.Fatal(err)
	}
	legacy := filepath.Join(filepath.Dir(s.cfg.StatePath), "legacy.json")
	if err = RollbackStateToV1(s.cfg.StatePath, legacy); err == nil || !strings.Contains(err.Error(), "legacy schema cannot retain direct initiation identities") {
		t.Fatalf("identity-losing rollback not rejected for original identity: %v", err)
	}
	if _, err = os.Stat(legacy); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("identity-losing rollback wrote a file")
	}
}

func TestP04DirectInitiationProviderUnknownAndCommitFence(t *testing.T) {
	t.Run("provider", func(t *testing.T) {
		s, p, req, body := directOnceFixture(t)
		p.fail = true
		if _, _, err := s.initiateDirectUploadOnce(context.Background(), p04Owner, directRequest, req, int64(len(body)), hashBytes(body)); err == nil {
			t.Fatal("missing provider failure")
		}
		if err := s.Close(); err != nil {
			t.Fatal(err)
		}
		reopened, err := New(s.cfg)
		if err != nil {
			t.Fatal(err)
		}
		defer reopened.Close()
		obs, err := reopened.GetDirectInitiation(p04Owner, directRequest)
		if err != nil || obs.Outcome != "UNKNOWN" || obs.UploadID != "" {
			t.Fatalf("provider unknown: %#v %v", obs, err)
		}
		if _, _, err = reopened.initiateDirectUploadOnce(context.Background(), p04Owner, directRequest, req, int64(len(body)), hashBytes(body)); !errors.Is(err, errDirectInitiationHeld) || p.count() != 1 {
			t.Fatalf("provider replay: %v", err)
		}
	})
	t.Run("prepare pending", func(t *testing.T) {
		s, p, req, body := directOnceFixture(t)
		s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC sync failure") }
		if _, _, err := s.initiateDirectUploadOnce(context.Background(), p04Owner, directRequest, req, int64(len(body)), hashBytes(body)); !errors.Is(err, errObjectCommitUnknown) || p.count() != 0 {
			t.Fatalf("prepare unknown: %v", err)
		}
		if err := s.Close(); err != nil {
			t.Fatal(err)
		}
		reopened, err := New(s.cfg)
		if err != nil {
			t.Fatal(err)
		}
		defer reopened.Close()
		if _, err = reopened.GetDirectInitiation(p04Owner, directRequest); !errors.Is(err, errObjectCommitUnknown) {
			t.Fatalf("restart bypassed fence: %v", err)
		}
		reopened.cfg.stateDirectorySync = syncObjectDirectory
		if _, err = reopened.ReconcileObjectCommit(context.Background()); err != nil {
			t.Fatal(err)
		}
		if _, _, err = reopened.initiateDirectUploadOnce(context.Background(), p04Owner, directRequest, req, int64(len(body)), hashBytes(body)); !errors.Is(err, errDirectInitiationHeld) || p.count() != 0 {
			t.Fatalf("reconciled tombstone: %v", err)
		}
	})
	t.Run("initiation snapshot pending", func(t *testing.T) {
		s, p, req, body := directOnceFixture(t)
		calls := 0
		s.cfg.stateDirectorySync = func(path string) error {
			calls++
			if calls == 2 {
				return errors.New("PUBLIC post-presign sync failure")
			}
			return syncObjectDirectory(path)
		}
		if _, _, err := s.initiateDirectUploadOnce(context.Background(), p04Owner, directRequest, req, int64(len(body)), hashBytes(body)); !errors.Is(err, errObjectCommitUnknown) || p.count() != 1 {
			t.Fatalf("initiation unknown: %v", err)
		}
		if err := s.Close(); err != nil {
			t.Fatal(err)
		}
		reopened, err := New(s.cfg)
		if err != nil {
			t.Fatal(err)
		}
		defer reopened.Close()
		if _, err = reopened.GetDirectInitiation(p04Owner, directRequest); !errors.Is(err, errObjectCommitUnknown) {
			t.Fatalf("unfenced observation: %v", err)
		}
		reopened.cfg.stateDirectorySync = syncObjectDirectory
		if _, err = reopened.ReconcileObjectCommit(context.Background()); err != nil {
			t.Fatal(err)
		}
		observation, err := reopened.GetDirectInitiation(p04Owner, directRequest)
		if err != nil || observation.Outcome != "INITIATED" || observation.UploadID == "" {
			t.Fatalf("original initiation missing: %#v %v", observation, err)
		}
		if _, _, err = reopened.initiateDirectUploadOnce(context.Background(), p04Owner, directRequest, req, int64(len(body)), hashBytes(body)); !errors.Is(err, errDirectInitiationHeld) || p.count() != 1 {
			t.Fatalf("replayed original: %v", err)
		}
	})
}
