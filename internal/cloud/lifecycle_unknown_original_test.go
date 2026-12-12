package cloud

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

type p04LifecycleAppliedLost struct{ *lifecycleTestStore }

func (s p04LifecycleAppliedLost) Transition(ctx context.Context, req StorageTransitionRequest) (StorageTransitionResult, error) {
	_, err := s.lifecycleTestStore.Transition(ctx, req)
	if err != nil {
		return StorageTransitionResult{}, err
	}
	return StorageTransitionResult{}, errors.New("PUBLIC provider completion response lost")
}

type p04BlockedLifecycleProcess struct{ LocalObjectStore }

func (s p04BlockedLifecycleProcess) Transition(_ context.Context, req StorageTransitionRequest) (StorageTransitionResult, error) {
	fmt.Println("PUBLIC_TRANSITION_ENTERED " + req.TransitionID)
	_, _ = io.Copy(io.Discard, os.Stdin)
	return StorageTransitionResult{}, errors.New("PUBLIC interrupted")
}

func TestP04LifecycleKillDuringProviderDoesNotReplay(t *testing.T) {
	if os.Getenv("P04_LIFECYCLE_CHILD") == "1" {
		dir := os.Getenv("P04_LIFECYCLE_DIR")
		store := p04BlockedLifecycleProcess{LocalObjectStore{Root: filepath.Join(dir, "objects")}}
		s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: store.Root, ObjectStore: store})
		if err != nil {
			os.Exit(21)
		}
		obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "public", Content: []byte("PUBLIC")})
		if err != nil {
			os.Exit(22)
		}
		_, _ = s.TransitionStorageClass(context.Background(), p04Owner, "cloud", obj.ID, StorageClassCold)
		os.Exit(23)
	}
	dir := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(exe, "-test.run=^TestP04LifecycleKillDuringProviderDoesNotReplay$")
	cmd.Env = []string{"P04_LIFECYCLE_CHILD=1", "P04_LIFECYCLE_DIR=" + dir}
	in, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = in.Close()
		if cmd.ProcessState == nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	})
	line, err := bufio.NewReader(out).ReadString('\n')
	if err != nil || !strings.HasPrefix(line, "PUBLIC_TRANSITION_ENTERED ") {
		t.Fatalf("provider entry: %q %v", line, err)
	}
	id := strings.TrimSpace(strings.TrimPrefix(line, "PUBLIC_TRANSITION_ENTERED "))
	if err = cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = cmd.Wait()
	store := &lifecycleTestStore{LocalObjectStore: LocalObjectStore{Root: filepath.Join(dir, "objects")}}
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: store.Root, ObjectStore: store})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	if _, err = s.RetryStorageTransition(context.Background(), p04Owner, "cloud", id); !errors.Is(err, ErrStorageTransitionUnknown) {
		t.Fatalf("cold retry: %v", err)
	}
	if _, err = s.RecoverPendingStorageTransitions(context.Background(), 4); !errors.Is(err, ErrStorageTransitionUnknown) {
		t.Fatalf("cold worker: %v", err)
	}
	store.mu.Lock()
	calls := len(store.calls)
	store.mu.Unlock()
	if calls != 0 {
		t.Fatalf("cold replay calls=%d", calls)
	}
	got, err := s.StorageTransitions(p04Owner, "cloud", "")
	if err != nil || len(got) != 1 || got[0].ID != id || got[0].Status != "pending" {
		t.Fatalf("original retained: %+v %v", got, err)
	}
}

func TestP04LifecycleLostResultIsNeverReplayed(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	obj := p04File(t, s, p04Owner)
	base := &lifecycleTestStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}}
	s.cfg.ObjectStore = p04LifecycleAppliedLost{base}
	original, err := s.TransitionStorageClass(context.Background(), p04Owner, "cloud", obj.ID, StorageClassCold)
	if !errors.Is(err, ErrStorageTransitionUnknown) || original.ID == "" {
		t.Fatalf("lost original: %+v %v", original, err)
	}
	_, retryErr := s.RetryStorageTransition(context.Background(), p04Owner, "cloud", original.ID)
	base.mu.Lock()
	calls := len(base.calls)
	base.mu.Unlock()
	if !errors.Is(retryErr, ErrStorageTransitionUnknown) || calls != 1 {
		t.Fatalf("unknown original replayed: err=%v calls=%d", retryErr, calls)
	}
	cfg := s.cfg
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = reopened.Close() })
	if _, err = reopened.RetryStorageTransition(context.Background(), p04Owner, "cloud", original.ID); !errors.Is(err, ErrStorageTransitionUnknown) {
		t.Fatalf("cold original retry: %v", err)
	}
	base.mu.Lock()
	calls = len(base.calls)
	base.mu.Unlock()
	if calls != 1 {
		t.Fatalf("cold original replayed: calls=%d", calls)
	}
}

func TestP04LifecycleMismatchedResultRemainsUnknown(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	obj := p04File(t, s, p04Owner)
	store := &lifecycleTestStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}, mismatch: true}
	s.cfg.ObjectStore = store
	original, err := s.TransitionStorageClass(context.Background(), p04Owner, "cloud", obj.ID, StorageClassCold)
	if !errors.Is(err, ErrStorageTransitionUnknown) || original.ID == "" {
		t.Fatalf("mismatched response: %+v %v", original, err)
	}
	if _, err = s.RetryStorageTransition(context.Background(), p04Owner, "cloud", original.ID); !errors.Is(err, ErrStorageTransitionUnknown) {
		t.Fatalf("mismatched retry: %v", err)
	}
	store.mu.Lock()
	calls := len(store.calls)
	store.mu.Unlock()
	if calls != 1 {
		t.Fatalf("mismatch caused %d provider calls", calls)
	}
}

func TestP04LifecycleHTTPUnknownCarriesOriginalID(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	obj := p04File(t, s, p04Owner)
	base := &lifecycleTestStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}}
	s.cfg.ObjectStore = p04LifecycleAppliedLost{base}
	server := NewServer(s)
	r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"target":"cold"}`))
	r.SetPathValue("id", obj.ID)
	w := httptest.NewRecorder()
	server.transitionStorageClass(w, r, Session{Account: p04Owner, Product: "cloud", Scopes: []string{"files.write"}})
	var got struct {
		Outcome      string `json:"outcome"`
		TransitionID string `json:"transitionId"`
	}
	if w.Code != http.StatusServiceUnavailable || json.Unmarshal(w.Body.Bytes(), &got) != nil || got.Outcome != "UNKNOWN" || got.TransitionID == "" || strings.Contains(w.Body.String(), s.cfg.ObjectDir) || strings.Contains(w.Body.String(), "PUBLIC provider completion response lost") {
		t.Fatalf("HTTP unknown status=%d response=%s", w.Code, w.Body.String())
	}
	r = httptest.NewRequest(http.MethodPost, "/", nil)
	r.SetPathValue("transition", got.TransitionID)
	w = httptest.NewRecorder()
	server.retryStorageTransition(w, r, Session{Account: p04Owner, Product: "cloud", Scopes: []string{"files.write"}})
	if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"outcome":"UNKNOWN"`) {
		t.Fatalf("HTTP retry status=%d", w.Code)
	}
	base.mu.Lock()
	calls := len(base.calls)
	base.mu.Unlock()
	if calls != 1 {
		t.Fatalf("HTTP retry entered provider %d times", calls)
	}
}
