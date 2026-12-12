package participation

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type reviewLateReader struct {
	*readPublicReader
	cancel context.CancelFunc
	wait   bool
}

func (r reviewLateReader) Current(ctx context.Context, q Request) (Conditions, error) {
	c, err := r.readPublicReader.Current(ctx, q)
	if r.cancel != nil {
		r.cancel()
	}
	if r.wait {
		<-ctx.Done()
	}
	// Deliberately return an otherwise valid response after cancellation.
	return c, err
}

func TestParticipationReviewRejectsCancelledCurrentResponse(t *testing.T) {
	for _, mode := range []string{"live", "cancelled", "deadline"} {
		t.Run(mode, func(t *testing.T) {
			n := Network{Genesis: strings.Repeat("a", 64), NetworkID32: strings.Repeat("b", 64), NativeChainID: "6423", CometChainID: "PUBLIC-comet"}
			base := &readPublicReader{network: n}
			wallet := &readPublicWallet{network: n}
			dir, err := filepath.EvalSymlinks(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			s, err := New(filepath.Join(dir, "journal.json"), base, wallet)
			if err != nil {
				t.Fatal(err)
			}
			defer s.Close()
			req := Request{RequestID: "PUBLIC-review-context", Owner: "0x" + strings.Repeat("4", 40), Action: Delegate, Validator: "PUBLIC-validator", AmountYNXT: "1", FeeCapYNXT: "1", ExpiresAt: time.Now().Add(3 * time.Minute).UTC().Format(time.RFC3339Nano)}
			entry, err := s.Prepare(context.Background(), req)
			if err != nil {
				t.Fatal(err)
			}
			before, err := os.ReadFile(s.path)
			if err != nil {
				t.Fatal(err)
			}
			walletCalls := wallet.calls.Load()
			ctx := context.Background()
			var cancel context.CancelFunc
			switch mode {
			case "cancelled":
				ctx, cancel = context.WithCancel(ctx)
				defer cancel()
				s.reader = reviewLateReader{readPublicReader: base, cancel: cancel}
			case "deadline":
				ctx, cancel = context.WithTimeout(ctx, 20*time.Millisecond)
				defer cancel()
				s.reader = reviewLateReader{readPublicReader: base, wait: true}
			default:
				s.reader = reviewLateReader{readPublicReader: base}
			}
			review, err := s.Review(ctx, entry.ID)
			switch mode {
			case "live":
				if err != nil || review.ConditionStatus != "CURRENT_RPC_REPORTED" || review.Current == nil {
					t.Fatalf("live review changed: %+v %v", review, err)
				}
			case "cancelled":
				if !errors.Is(err, context.Canceled) || review.ConditionStatus != "CANCELLED" || review.Current != nil {
					t.Fatalf("cancelled review promoted: %+v %v", review, err)
				}
			case "deadline":
				if !errors.Is(err, context.DeadlineExceeded) || review.ConditionStatus != "CANCELLED" || review.Current != nil {
					t.Fatalf("late review promoted: %+v %v", review, err)
				}
			}
			after, err := os.ReadFile(s.path)
			if err != nil || !bytes.Equal(before, after) || wallet.calls.Load() != walletCalls {
				t.Fatal("review wrote original or contacted wallet")
			}
			original, ok := s.Get(entry.ID)
			if !ok || original.ID != entry.ID || original.Binding != entry.Binding || original.State != entry.State {
				t.Fatal("original entry changed")
			}
		})
	}
}

// The reader holds the service lock before returning. The context wrapper
// signals only after Review's first post-read cancellation check has passed.
type reviewFinalLockReader struct {
	*readPublicReader
	service *Service
	held    *atomic.Bool
}

func (r reviewFinalLockReader) Current(ctx context.Context, q Request) (Conditions, error) {
	c, err := r.readPublicReader.Current(ctx, q)
	r.service.mu.Lock()
	r.held.Store(true)
	return c, err
}

type reviewFinalLockContext struct {
	context.Context
	calls   atomic.Int32
	checked chan struct{}
}

func (c *reviewFinalLockContext) Err() error {
	if c.calls.Add(1) == 2 {
		close(c.checked)
		return nil // Capture the pre-cancellation result before releasing the test.
	}
	return c.Context.Err()
}
func TestParticipationReviewCancellationDuringFinalLock(t *testing.T) {
	n := Network{Genesis: strings.Repeat("a", 64), NetworkID32: strings.Repeat("b", 64), NativeChainID: "6423", CometChainID: "PUBLIC-comet"}
	base := &readPublicReader{network: n}
	wallet := &readPublicWallet{network: n}
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s, err := New(filepath.Join(dir, "journal.json"), base, wallet)
	if err != nil {
		t.Fatal(err)
	}
	var held atomic.Bool
	var cancel context.CancelFunc
	finished := make(chan struct{})
	started := false
	defer func() {
		if cancel != nil {
			cancel()
		}
		if !started {
			_ = s.Close()
			return
		}
		until := time.NewTimer(3 * time.Second)
		defer until.Stop()
		for {
			if held.CompareAndSwap(true, false) {
				s.mu.Unlock()
			}
			select {
			case <-finished:
				_ = s.Close()
				return
			case <-until.C:
				return // Preserve the failure; never block test cleanup.
			case <-time.After(time.Millisecond):
			}
		}
	}()
	req := Request{RequestID: "PUBLIC-review-final-lock", Owner: "0x" + strings.Repeat("4", 40), Action: Delegate, Validator: "PUBLIC-validator", AmountYNXT: "1", FeeCapYNXT: "1", ExpiresAt: time.Now().Add(3 * time.Minute).UTC().Format(time.RFC3339Nano)}
	entry, err := s.Prepare(context.Background(), req)
	if err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(s.path)
	if err != nil {
		t.Fatal(err)
	}
	walletCalls := wallet.calls.Load()
	var parent context.Context
	parent, cancel = context.WithCancel(context.Background())
	ctx := &reviewFinalLockContext{Context: parent, checked: make(chan struct{})}
	s.reader = reviewFinalLockReader{readPublicReader: base, service: s, held: &held}
	type answer struct {
		review Review
		err    error
	}
	done := make(chan answer, 1)
	started = true
	go func() { defer close(finished); review, err := s.Review(ctx, entry.ID); done <- answer{review, err} }()
	select {
	case <-ctx.checked:
	case <-time.After(3 * time.Second):
		t.Fatal("review did not pass post-read check")
	}
	cancel()
	if !held.CompareAndSwap(true, false) {
		t.Fatal("test did not hold final lock")
	}
	s.mu.Unlock()
	select {
	case got := <-done:
		if !errors.Is(got.err, context.Canceled) || got.review.ConditionStatus != "CANCELLED" || got.review.Current != nil {
			t.Fatalf("lock-wait cancellation promoted: %+v %v", got.review, got.err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("review did not leave final lock")
	}
	after, err := os.ReadFile(s.path)
	if err != nil || !bytes.Equal(before, after) || wallet.calls.Load() != walletCalls {
		t.Fatal("review wrote original or contacted wallet")
	}
}
