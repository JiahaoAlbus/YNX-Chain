package cloud

import (
	"context"
	"errors"
	"testing"
)

// The pending request and unrelated UNKNOWN are real persisted operations.
// The in-memory active marker represents the pre-provider scheduling window.
func TestP04LifecycleFenceBeforeProviderRetiresActive(t *testing.T) {
	s := p04Service(t)
	obj := p04File(t, s, p04Owner)
	store := &lifecycleTestStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}}
	s.cfg.ObjectStore = store
	s.mu.Lock()
	version := s.state.Versions[obj.ID][0]
	transition := StorageTransition{ID: newID("storage-transition"), Product: "cloud", Owner: p04Owner, ObjectID: obj.ID, Version: version.Number, Ref: version.BlobPath, Hash: version.Hash, From: StorageClassHot, To: StorageClassCold, Status: "pending", Attempts: 1, RequestedAt: s.cfg.Now(), UpdatedAt: s.cfg.Now()}
	s.state.StorageTransitions[transition.ID] = transition
	s.lifecycleActive[transition.ID] = true
	if err := s.persist("storage.transition.requested", p04Owner, obj.ID, map[string]any{"product": "cloud", "transitionId": transition.ID}); err != nil {
		s.mu.Unlock()
		t.Fatal(err)
	}
	s.mu.Unlock()
	copy := publicCopyService(s)
	if _, err := copy.executeStorageTransition(context.Background(), transition); !errors.Is(err, ErrOriginalServiceIdentity) {
		t.Fatalf("copied service accepted: %v", err)
	}
	s.mu.Lock()
	copyRetainedActive := s.lifecycleActive[transition.ID]
	s.mu.Unlock()
	if !copyRetainedActive {
		t.Fatal("copied service retired the original execution")
	}
	cause := errors.New("PUBLIC unrelated post-rename sync failure")
	s.cfg.stateDirectorySync = func(string) error { return cause }
	if _, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFolder, Name: "PUBLIC unrelated"}); !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, cause) {
		t.Fatalf("unrelated original UNKNOWN: %v", err)
	}
	got, err := s.executeStorageTransition(context.Background(), transition)
	if !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, ErrStorageTransitionUnknown) || got.ID != transition.ID {
		t.Errorf("pre-provider original lost: %+v %v", got, err)
	}
	s.mu.Lock()
	active := s.lifecycleActive[transition.ID]
	s.mu.Unlock()
	if active {
		t.Error("retired pre-provider execution is still active")
	}
	store.mu.Lock()
	calls := len(store.calls)
	store.mu.Unlock()
	if calls != 0 {
		t.Fatalf("provider entered %d times", calls)
	}
	s.cfg.stateDirectorySync = syncObjectDirectory
	if _, err = s.ReconcileObjectCommit(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err = s.RecoverPendingStorageTransitions(context.Background(), 4); !errors.Is(err, ErrStorageTransitionUnknown) {
		t.Errorf("pending original not reported: %v", err)
	}
	cfg := s.cfg
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if _, err = reopened.RecoverPendingStorageTransitions(context.Background(), 4); !errors.Is(err, ErrStorageTransitionUnknown) {
		t.Fatalf("cold original not retained: %v", err)
	}
	original, err := reopened.StorageTransitions(p04Owner, "cloud", obj.ID)
	if err != nil || len(original) != 1 || original[0].ID != transition.ID || original[0].Status != "pending" {
		t.Fatalf("original lost: %+v %v", original, err)
	}
	store.mu.Lock()
	calls = len(store.calls)
	store.mu.Unlock()
	if calls != 0 {
		t.Fatalf("cold replay: %d", calls)
	}
}
