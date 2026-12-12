package cloud

import (
	"context"
	"errors"
	"os"
	"testing"
)

func TestP04LifecycleNoProviderDoesNotCreateOriginal(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	obj := p04File(t, s, p04Owner)
	before, err := os.ReadFile(s.cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	transition, err := s.TransitionStorageClass(context.Background(), p04Owner, "cloud", obj.ID, StorageClassCold)
	if err == nil || transition.ID != "" {
		t.Fatalf("missing provider: %+v %v", transition, err)
	}
	records, err := s.StorageTransitions(p04Owner, "cloud", obj.ID)
	if err != nil || len(records) != 0 {
		t.Fatalf("missing provider created original: %+v %v", records, err)
	}
	after, err := os.ReadFile(s.cfg.StatePath)
	if err != nil || string(before) != string(after) {
		t.Fatalf("missing provider wrote state: %v", err)
	}
	store := &lifecycleTestStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}}
	s.cfg.ObjectStore = store
	transition, err = s.TransitionStorageClass(context.Background(), p04Owner, "cloud", obj.ID, StorageClassCold)
	if err != nil || transition.Status != "completed" {
		t.Fatalf("provider supplied later: status=%q err=%v", transition.Status, err)
	}
}

func TestP04LifecyclePreCanceledNeverEntersProvider(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	obj := p04File(t, s, p04Owner)
	store := &lifecycleTestStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}}
	s.cfg.ObjectStore = store
	before, err := os.ReadFile(s.cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	transition, err := s.TransitionStorageClass(ctx, p04Owner, "cloud", obj.ID, StorageClassCold)
	if !errors.Is(err, context.Canceled) || transition.ID != "" {
		t.Fatalf("pre-canceled: %+v %v", transition, err)
	}
	store.mu.Lock()
	calls := len(store.calls)
	store.mu.Unlock()
	if calls != 0 {
		t.Fatalf("pre-canceled entered provider %d times", calls)
	}
	after, err := os.ReadFile(s.cfg.StatePath)
	if err != nil || string(before) != string(after) {
		t.Fatalf("pre-canceled wrote state: %v", err)
	}
}

func TestP04LifecycleTypedNilProviderDoesNotCreateOriginal(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	obj := p04File(t, s, p04Owner)
	var unavailable *lifecycleTestStore
	s.cfg.ObjectStore = unavailable
	before, err := os.ReadFile(s.cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	var transition StorageTransition
	var panicValue any
	func() {
		defer func() { panicValue = recover() }()
		transition, err = s.TransitionStorageClass(context.Background(), p04Owner, "cloud", obj.ID, StorageClassCold)
	}()
	if panicValue != nil {
		t.Fatalf("typed nil provider panicked: %v", panicValue)
	}
	if err == nil || transition.ID != "" {
		t.Fatalf("typed nil provider: %+v %v", transition, err)
	}
	after, err := os.ReadFile(s.cfg.StatePath)
	if err != nil || string(before) != string(after) {
		t.Fatalf("typed nil provider wrote state: %v", err)
	}
}
