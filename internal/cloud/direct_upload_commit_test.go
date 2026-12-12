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
	"testing"
)

func directCommitFixture(t *testing.T) (*Service, DirectUpload) {
	t.Helper()
	dir := t.TempDir()
	body := []byte("PUBLIC direct original")
	store := directTestStore{LocalObjectStore: LocalObjectStore{Root: filepath.Join(dir, "objects")}, Body: body}
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: store.Root, ObjectStore: store, QuotaBytes: 1 << 20})
	if err != nil {
		t.Fatal(err)
	}
	u, _, err := s.InitiateDirectUpload(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.bin"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	return s, u
}

func TestP04DirectCommitBindingDurableAndOwner(t *testing.T) {
	s, u := directCommitFixture(t)
	if got, err := s.GetDirectUpload(p04Owner, u.ID); err != nil || got.CommitOutcome != "UNKNOWN" || got.ObjectID != "" {
		t.Fatalf("uncompleted: %#v %v", got, err)
	}
	obj, err := s.CompleteDirectUpload(context.Background(), p04Owner, u.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(s.cfg)
	if err != nil {
		t.Fatal(err)
	}
	got, err := reopened.GetDirectUpload(p04Owner, u.ID)
	if err != nil || got.CommitOutcome != "COMMITTED" || got.ObjectID != obj.ID || got.ProviderRef != "" {
		t.Fatalf("durable original binding: %#v %v", got, err)
	}
	if reopened.state.Objects[got.ObjectID].ID != obj.ID {
		t.Fatal("binding and object were not in the same snapshot")
	}
	if _, err := reopened.GetDirectUpload(p04Other, u.ID); !errors.Is(err, ErrDenied) {
		t.Fatalf("other owner: %v", err)
	}
	request := httptest.NewRequest(http.MethodGet, "/api/v1/direct-uploads/"+u.ID, nil)
	request.SetPathValue("upload", u.ID)
	server := &Server{service: reopened}
	response := httptest.NewRecorder()
	server.getDirectUpload(response, request, Session{Account: p04Owner, Product: "cloud", Scopes: []string{"files.write"}})
	var view DirectUpload
	if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &view) != nil || view.CommitOutcome != "COMMITTED" || view.ObjectID != obj.ID || view.ProviderRef != "" {
		t.Fatalf("owner HTTP observation: %d %#v", response.Code, view)
	}
	response = httptest.NewRecorder()
	server.getDirectUpload(response, request, Session{Account: p04Other, Product: "cloud", Scopes: []string{"files.write"}})
	if response.Code != http.StatusForbidden {
		t.Fatalf("other owner HTTP status: %d", response.Code)
	}
	response = httptest.NewRecorder()
	server.getDirectUpload(response, request, Session{Account: p04Owner, Product: "cloud", Scopes: []string{"files.read"}})
	if response.Code != http.StatusForbidden {
		t.Fatalf("missing scope HTTP status: %d", response.Code)
	}
	if _, err := reopened.CompleteDirectUpload(context.Background(), p04Owner, u.ID); err == nil {
		t.Fatal("repeated completion admitted")
	}
	if err = reopened.Close(); err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(filepath.Dir(s.cfg.StatePath), "legacy.json")
	if err := RollbackStateToV1(s.cfg.StatePath, dest); err == nil || !strings.Contains(err.Error(), "legacy schema cannot retain direct upload object binding") {
		t.Fatalf("lossy rollback was not rejected for original binding: %v", err)
	}
	if _, err := os.Stat(dest); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("lossy rollback wrote destination")
	}
}

func TestP04DirectCommitUnknownColdRestartAndReconcile(t *testing.T) {
	s, u := directCommitFixture(t)
	failure := errors.New("PUBLIC post-rename sync failure")
	s.cfg.stateDirectorySync = func(string) error { return failure }
	if _, err := s.CompleteDirectUpload(context.Background(), p04Owner, u.ID); !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, failure) {
		t.Fatalf("first cause: %v", err)
	}
	if s.objectPending == nil || s.objectPending.action != "direct.complete" {
		t.Fatal("original intent missing")
	}
	var snapshot persistentState
	raw, err := os.ReadFile(s.cfg.StatePath)
	if err != nil || json.Unmarshal(raw, &snapshot) != nil {
		t.Fatal("snapshot unavailable")
	}
	bound := snapshot.DirectUploads[u.ID].ObjectID
	if bound == "" || snapshot.Objects[bound].ID != bound {
		t.Fatal("renamed candidate lacks same-snapshot binding")
	}
	if _, err = s.GetDirectUpload(p04Owner, u.ID); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("memory read bypassed fence: %v", err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(s.cfg)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = reopened.GetDirectUpload(p04Owner, u.ID); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("restart read bypassed fence: %v", err)
	}
	reopened.cfg.stateDirectorySync = syncObjectDirectory
	observation, err := reopened.ReconcileObjectCommit(context.Background())
	if err != nil || observation.ObjectID != bound {
		t.Fatalf("original reconcile: %#v %v", observation, err)
	}
	got, err := reopened.GetDirectUpload(p04Owner, u.ID)
	if err != nil || got.CommitOutcome != "COMMITTED" || got.ObjectID != bound {
		t.Fatalf("reconciled binding: %#v %v", got, err)
	}
}

func TestP04DirectCommitLegacyAndHTTPFence(t *testing.T) {
	s, u := directCommitFixture(t)
	s.mu.Lock()
	legacy := s.state.DirectUploads[u.ID]
	legacy.Status = "completed"
	s.state.DirectUploads[u.ID] = legacy
	s.mu.Unlock()
	got, err := s.GetDirectUpload(p04Owner, u.ID)
	if err != nil || got.CommitOutcome != "UNKNOWN" || got.ObjectID != "" {
		t.Fatalf("legacy was invented: %#v %v", got, err)
	}
	r := httptest.NewRequest(http.MethodGet, "/api/v1/direct-uploads/"+u.ID, nil)
	r.SetPathValue("upload", u.ID)
	server := &Server{service: s}
	session := Session{Account: p04Owner, Product: "cloud", Scopes: []string{"files.write"}}
	s.objectWriteErr = errObjectCommitUnknown
	w := httptest.NewRecorder()
	server.getDirectUpload(w, r, session)
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("HTTP UNKNOWN status = %d", w.Code)
	}
	var body map[string]any
	if json.Unmarshal(w.Body.Bytes(), &body) != nil || body["outcome"] != "UNKNOWN" {
		t.Fatalf("HTTP UNKNOWN body: %s", w.Body.String())
	}
	if _, exists := body["objectId"]; exists {
		t.Fatal("fenced response exposed object ID")
	}
}

func TestP04DirectCommitOldSnapshotMigrationAndPendingPreserved(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	legacy := newState()
	legacy.SchemaVersion = 7
	legacy.DirectUploads["direct_legacy"] = DirectUpload{ID: "direct_legacy", Owner: p04Owner, Product: "cloud", Status: "completed"}
	if err := saveState(path, &legacy); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	journal, err := openObjectIntent(path+".object-commit", true)
	if err != nil {
		t.Fatal(err)
	}
	if err = writeObjectIntent(journal, objectCommitIntent{Version: 1, State: "pending", Action: "direct.complete", Integrity: legacy.IntegrityHash, Previous: legacy.IntegrityHash}); err != nil {
		t.Fatal(err)
	}
	if err = journal.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err = loadState(path); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("pending old snapshot migrated: %v", err)
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("pending old snapshot changed")
	}
	journal, err = openObjectIntent(path+".object-commit", false)
	if err != nil {
		t.Fatal(err)
	}
	if err = writeObjectIntent(journal, objectCommitIntent{Version: 1, State: "clear"}); err != nil {
		t.Fatal(err)
	}
	if err = journal.Close(); err != nil {
		t.Fatal(err)
	}
	migrated, err := New(Config{StatePath: path, ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	got, err := migrated.GetDirectUpload(p04Owner, "direct_legacy")
	if err != nil || got.CommitOutcome != "UNKNOWN" || got.ObjectID != "" || migrated.state.SchemaVersion != CurrentStateSchemaVersion {
		t.Fatalf("old record migrated incorrectly: %#v %v", got, err)
	}
	backup, err := os.ReadFile(path + ".v7.bak")
	if err != nil || !bytes.Equal(before, backup) {
		t.Fatal("original migration backup not preserved")
	}
}
