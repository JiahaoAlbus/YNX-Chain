package cloud

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

type publicHeldAI struct {
	entered chan struct{}
	release chan struct{}
	once    sync.Once
}

func (*publicHeldAI) Status(context.Context) (string, string, bool) { return "PUBLIC", "PUBLIC", true }
func (p *publicHeldAI) Complete(context.Context, string, []AIContext) (string, error) {
	p.once.Do(func() { close(p.entered) })
	<-p.release // Deliberately ignores cancellation until the real provider returns.
	return "PUBLIC", nil
}

func TestP04PrivateHostRetainsOwnedAIUntilPhysicalReturn(t *testing.T) {
	provider := &publicHeldAI{entered: make(chan struct{}), release: make(chan struct{})}
	var release sync.Once
	t.Cleanup(func() { release.Do(func() { close(provider.release) }) })
	cfg := p04PrivateHostConfig(t)
	cfg.Cloud.AIProvider = provider
	h, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, err := h.Service()
	if err != nil {
		t.Fatal(err)
	}
	obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.txt", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.CreateAIJob(context.Background(), p04Owner, "cloud", "summarize", "PUBLIC", []string{obj.ID}, []int{1}, true); err != nil {
		t.Fatal(err)
	}
	select {
	case <-provider.entered:
	case <-time.After(2 * time.Second):
		t.Fatal("provider not entered")
	}
	h.Retire()
	if _, err = s.CreateAIJob(context.Background(), p04Owner, "cloud", "summarize", "PUBLIC", []string{obj.ID}, []int{1}, true); !errors.Is(err, ErrOriginalPrivateHostUnavailable) {
		t.Fatalf("retired AI admission: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if err = h.Join(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("join returned before provider: %v", err)
	}
	if err = h.Close(); !errors.Is(err, ErrOriginalPrivateHostChildrenRetained) {
		t.Fatalf("close released provider: %v", err)
	}
	release.Do(func() { close(provider.release) })
	ctx2, cancel2 := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel2()
	if err = h.Join(ctx2); err != nil {
		t.Fatalf("join after real return: %v", err)
	}
	if err = h.Close(); !errors.Is(err, ErrOriginalPrivateHostChildrenRetained) {
		t.Fatalf("first retained error lost: %v", err)
	}
}

func TestP04OwnedAIConsentUnknownDoesNotLaunchProvider(t *testing.T) {
	provider := &publicHeldAI{entered: make(chan struct{}), release: make(chan struct{})}
	defer close(provider.release)
	s := p04Service(t)
	s.cfg.AIProvider = provider
	obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.txt", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	failure := errors.New("PUBLIC consent directory sync failure")
	s.cfg.stateDirectorySync = func(string) error { return failure }
	if _, err = s.CreateAIJob(context.Background(), p04Owner, "cloud", "summarize", "PUBLIC", []string{obj.ID}, []int{1}, true); !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, failure) {
		t.Fatalf("consent unknown lost: %v", err)
	}
	select {
	case <-provider.entered:
		t.Fatal("provider entered after unknown consent")
	default:
	}
	if s.objectPending == nil || s.objectPending.action != "ai.consent" {
		t.Fatal("original consent journal not retained")
	}
	s.retireOwnedAI()
	if !s.ownedAIDrained() {
		t.Fatal("unstarted provider retained an AI child")
	}
}
