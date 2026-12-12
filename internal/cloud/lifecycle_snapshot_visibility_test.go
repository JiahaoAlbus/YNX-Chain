package cloud

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

type p04LifecycleAfterProvider struct {
	*lifecycleTestStore
	after func()
}

func (p *p04LifecycleAfterProvider) Transition(ctx context.Context, in StorageTransitionRequest) (StorageTransitionResult, error) {
	result, err := p.lifecycleTestStore.Transition(ctx, in)
	if err == nil {
		p.after()
	}
	return result, err
}

func TestP04LifecycleSnapshotUnknownReadAndColdReconcile(t *testing.T) {
	s := p04Service(t)
	s.cfg.WalletVerifier = acceptWallet{}
	dir := filepath.Dir(s.cfg.StatePath)
	obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Product: "cloud", Kind: KindFile, Name: "PUBLIC-A", Content: []byte("A")})
	if err != nil {
		t.Fatal(err)
	}
	other, err := s.Create(context.Background(), owner, CreateObjectRequest{Product: "cloud", Kind: KindFile, Name: "PUBLIC-B", Content: []byte("B")})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Grant(owner, obj.ID, viewer, "viewer", nil); err != nil {
		t.Fatal(err)
	}
	token, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "PUBLIC_LIFECYCLE_SNAPSHOT", []string{"audit.read", "files.read", "files.write"}))
	if err != nil {
		t.Fatal(err)
	}
	otherEnvelope := testWalletEnvelope(t, s, "cloud", "PUBLIC_LIFECYCLE_OTHER", []string{"files.read"})
	otherEnvelope.WalletApproval.Account = p04Other
	challenge, err := s.CreateWalletChallenge(otherEnvelope.AuthorizationRequest, otherEnvelope.WalletApproval)
	if err != nil {
		t.Fatal(err)
	}
	otherEnvelope.GatewayCompletion.Challenge = challenge
	otherToken, _, err := s.CreateSession(context.Background(), otherEnvelope)
	if err != nil {
		t.Fatal(err)
	}
	viewerEnvelope := testWalletEnvelope(t, s, "cloud", "PUBLIC_LIFECYCLE_VIEWER", []string{"files.read"})
	viewerEnvelope.WalletApproval.Account = viewer
	challenge, err = s.CreateWalletChallenge(viewerEnvelope.AuthorizationRequest, viewerEnvelope.WalletApproval)
	if err != nil {
		t.Fatal(err)
	}
	viewerEnvelope.GatewayCompletion.Challenge = challenge
	viewerToken, _, err := s.CreateSession(context.Background(), viewerEnvelope)
	if err != nil {
		t.Fatal(err)
	}
	base := &lifecycleTestStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}}
	cause := errors.New("PUBLIC lifecycle completed directory sync failure")
	s.cfg.ObjectStore = &p04LifecycleAfterProvider{lifecycleTestStore: base, after: func() { s.cfg.stateDirectorySync = func(string) error { return cause } }}
	if _, err = s.TransitionStorageClass(context.Background(), owner, "cloud", obj.ID, StorageClassCold); !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, cause) {
		t.Fatal("original snapshot uncertainty lost cause", err)
	}
	if s.objectPending == nil || s.objectPending.action != "storage.transition.completed" {
		t.Fatal("original completion journal missing")
	}
	check := func(service *Service) {
		t.Helper()
		if _, e := service.StorageTransitions(owner, "cloud", obj.ID); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("transition status became definite", e)
		}
		if _, e := service.Get(owner, obj.ID); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("object became definite", e)
		}
		if _, e := service.Versions(owner, obj.ID); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("versions became definite", e)
		}
		if _, _, e := service.Content(owner, obj.ID, 0); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("content became definite", e)
		}
		if _, e := service.ListPage(owner, ListOptions{Product: "cloud"}); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("listing became definite", e)
		}
		if _, e := service.Audit(owner, "cloud"); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("audit became definite", e)
		}
		if _, _, e := service.ExportOwnedData(context.Background(), owner, "cloud"); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("export became definite", e)
		}
		if _, e := service.Get(owner, other.ID); e != nil {
			t.Fatal("unrelated object blocked", e)
		}
		if _, e := service.ListPage(owner, ListOptions{Product: "docs"}); e != nil {
			t.Fatal("unrelated product blocked", e)
		}
		if _, e := service.Get(p04Other, obj.ID); !errors.Is(e, ErrDenied) {
			t.Fatal("unrelated account learned original", e)
		}
		if _, e := service.Get(viewer, obj.ID); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("shared reader saw definite original", e)
		}
		if _, e := service.ListPage(viewer, ListOptions{Product: "cloud"}); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("shared reader list became definite", e)
		}
		if _, e := service.StorageTransitions(p04Other, "cloud", ""); e != nil {
			t.Fatal("unrelated transition list blocked", e)
		}
		if _, e := service.Audit(p04Other, "cloud"); e != nil {
			t.Fatal("unrelated audit blocked", e)
		}
		if _, e := service.Audit(owner, "docs"); e != nil {
			t.Fatal("unrelated product audit blocked", e)
		}
		if _, _, e := service.ExportOwnedData(context.Background(), owner, "docs"); e != nil {
			t.Fatal("unrelated product export blocked", e)
		}
		handler := NewServer(service).Handler()
		r := httptest.NewRequest(http.MethodGet, "/api/v1/objects/"+obj.ID, nil)
		r.Header.Set("Authorization", "Bearer "+otherToken)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != http.StatusForbidden {
			t.Fatal("unrelated account HTTP outcome changed", w.Code)
		}
		r = httptest.NewRequest(http.MethodGet, "/api/v1/objects/"+obj.ID, nil)
		r.Header.Set("Authorization", "Bearer "+viewerToken)
		w = httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"outcome":"UNKNOWN"`) {
			t.Fatal("shared reader HTTP outcome became definite", w.Code)
		}
		for _, path := range []string{"/api/v1/storage-transitions?objectId=" + obj.ID, "/api/v1/objects/" + obj.ID, "/api/v1/objects/" + obj.ID + "/versions", "/api/v1/objects/" + obj.ID + "/content", "/api/v1/objects", "/api/v1/audit", "/api/v1/export"} {
			r := httptest.NewRequest(http.MethodGet, path, nil)
			r.Header.Set("Authorization", "Bearer "+token)
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"outcome":"UNKNOWN"`) {
				t.Fatal("HTTP gave definite response", path, w.Code, w.Body.String())
			}
		}
	}
	check(s)
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects"), ObjectStore: base})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	check(s)
	observation, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || observation.Outcome != "COMMITTED" || observation.Action != "storage.transition.completed" {
		t.Fatal("same original did not reconcile", observation, err)
	}
	transitions, err := s.StorageTransitions(owner, "cloud", obj.ID)
	if err != nil || len(transitions) != 1 || transitions[0].Status != "completed" {
		t.Fatal("confirmed original missing", transitions, err)
	}
	got, err := s.Get(owner, obj.ID)
	if err != nil || got.StorageClass != StorageClassCold {
		t.Fatal("confirmed object class missing", got, err)
	}
	audit, err := s.Audit(owner, "cloud")
	if err != nil {
		t.Fatal("confirmed audit unavailable", err)
	}
	found := false
	for _, event := range audit {
		if event.Action == "storage.transition.completed" && event.ObjectID == obj.ID {
			found = true
		}
	}
	if !found {
		t.Fatal("confirmed original audit missing")
	}
	archive, manifest, err := s.ExportOwnedData(context.Background(), owner, "cloud")
	if err != nil || len(archive) == 0 || len(manifest.StorageTransitions) != 1 || manifest.StorageTransitions[0].Status != "completed" {
		t.Fatal("confirmed export unavailable", err)
	}
	base.mu.Lock()
	calls := len(base.calls)
	base.mu.Unlock()
	if calls != 1 {
		t.Fatal("provider was replayed", calls)
	}
}

func TestP04LifecycleSnapshotUnknownPrepareReadScope(t *testing.T) {
	s := p04Service(t)
	dir := filepath.Dir(s.cfg.StatePath)
	obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Product: "cloud", Kind: KindFile, Name: "PUBLIC", Content: []byte("A")})
	if err != nil {
		t.Fatal(err)
	}
	base := &lifecycleTestStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}}
	s.cfg.ObjectStore = base
	cause := errors.New("PUBLIC lifecycle prepare sync failure")
	s.cfg.stateDirectorySync = func(string) error { return cause }
	if _, err = s.TransitionStorageClass(context.Background(), p04Owner, "cloud", obj.ID, StorageClassCold); !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, cause) {
		t.Fatal("prepare uncertainty lost", err)
	}
	if s.objectPending == nil || s.objectPending.action != "storage.transition.requested" {
		t.Fatal("prepare journal missing")
	}
	check := func(service *Service) {
		t.Helper()
		if _, e := service.StorageTransitions(p04Owner, "cloud", obj.ID); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("prepare list became definite", e)
		}
		if _, e := service.Audit(p04Owner, "cloud"); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("prepare audit became definite", e)
		}
		if _, _, e := service.ExportOwnedData(context.Background(), p04Owner, "cloud"); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("prepare export became definite", e)
		}
		if got, e := service.Get(p04Owner, obj.ID); e != nil || got.StorageClass != StorageClassHot {
			t.Fatal("unchanged object unavailable", got, e)
		}
		if _, e := service.ListPage(p04Owner, ListOptions{Product: "cloud"}); e != nil {
			t.Fatal("unchanged object list unavailable", e)
		}
	}
	check(s)
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects"), ObjectStore: base})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	check(s)
	observation, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || observation.Outcome != "COMMITTED" || observation.Action != "storage.transition.requested" {
		t.Fatal("original prepare did not reconcile", observation, err)
	}
	transitions, err := s.StorageTransitions(p04Owner, "cloud", obj.ID)
	if err != nil || len(transitions) != 1 || transitions[0].Status != "pending" {
		t.Fatal("original pending record missing", transitions, err)
	}
	if _, err = s.RetryStorageTransition(context.Background(), p04Owner, "cloud", transitions[0].ID); !errors.Is(err, ErrStorageTransitionUnknown) {
		t.Fatal("original prepare authorized replay", err)
	}
	base.mu.Lock()
	calls := len(base.calls)
	base.mu.Unlock()
	if calls != 0 {
		t.Fatal("unconfirmed original entered provider", calls)
	}
}
