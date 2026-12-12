package resourceauthority

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

type publicSource struct {
	mu              sync.Mutex
	currentErr      error
	joinReady       chan struct{}
	closes, retires int
	complete        bool
}

type contextCurrentSource struct{ *publicSource }

func (s contextCurrentSource) Current(ctx context.Context) error {
	if err := s.publicSource.Current(ctx); err != nil {
		return err
	}
	return ctx.Err()
}

func (s *publicSource) Current(context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.currentErr
}
func (s *publicSource) Retire() error { s.mu.Lock(); defer s.mu.Unlock(); s.retires++; return nil }
func (s *publicSource) Join(ctx context.Context) (bool, error) {
	if s.joinReady != nil {
		select {
		case <-s.joinReady:
		case <-ctx.Done():
			return false, ctx.Err()
		}
	}
	return true, nil
}
func (s *publicSource) Close(context.Context) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closes++
	return s.complete, nil
}

func TestPartialPhysicalDrainPreservesFirstCauseAndOwner(t *testing.T) {
	first := errors.New("PUBLIC first acquisition failure")
	s := &publicSource{joinReady: make(chan struct{}), complete: true}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	o := adopt(ctx, s, first, true)
	a := o.Snapshot()
	if a.Code != "NOT_ADMITTED" || !a.PartialAcquired || !a.CleanupPending || a.PhysicalComplete || a.Current || a.FirstCauseCode != "SOURCE_ERROR" {
		t.Fatal(a)
	}
	close(s.joinReady)
	if complete, err := o.Close(context.Background()); !complete || err != nil {
		t.Fatal(complete, err)
	}
	a = o.Snapshot()
	if !a.PhysicalComplete || a.CleanupPending || a.Current || o.first != first || o.source != s {
		t.Fatal(a)
	}
	before := s.closes
	if complete, err := o.Close(context.Background()); !complete || err != nil || s.closes != before {
		t.Fatal("repeat Close changed original owner", complete, err)
	}
}

func TestCurrentLossRetiresWithoutReacquisition(t *testing.T) {
	s := &publicSource{complete: true}
	o := adopt(context.Background(), s, nil, true)
	if !o.Observe(context.Background()).Current {
		t.Fatal("initial observation missing")
	}
	s.mu.Lock()
	s.currentErr = errors.New("PUBLIC revoked")
	s.mu.Unlock()
	a := o.Observe(context.Background())
	if a.Current || a.Code != "NOT_ADMITTED" || !a.PhysicalComplete || s.closes != 1 {
		t.Fatal(a)
	}
	o.Observe(context.Background())
	if s.closes != 1 || o.source != s {
		t.Fatal("reopened original Source")
	}
}

func TestSealBlocksNewReviewWithoutClosingSharedSource(t *testing.T) {
	s := &publicSource{complete: true}
	o := adopt(context.Background(), s, nil, true)
	o.Seal()
	status := o.Snapshot()
	if status.Current || !status.CleanupPending || status.PhysicalComplete || s.retires != 0 || s.closes != 0 {
		t.Fatalf("seal changed physical custody: %+v", status)
	}
	if prepare, _ := o.ReviewAvailability(); prepare {
		t.Fatal("sealed owner admitted a new review")
	}
	if complete, err := o.Close(context.Background()); !complete || err != nil || s.retires != 1 || s.closes != 1 {
		t.Fatalf("original owner failed to close Source: complete=%v err=%v", complete, err)
	}
}

func TestCallerCancellationDoesNotRetireOriginalSource(t *testing.T) {
	for _, test := range []struct {
		name string
		ctx  func() (context.Context, context.CancelFunc)
	}{
		{"canceled", func() (context.Context, context.CancelFunc) {
			ctx, cancel := context.WithCancel(context.Background())
			cancel()
			return ctx, cancel
		}},
		{"deadline", func() (context.Context, context.CancelFunc) {
			return context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
		}},
	} {
		t.Run(test.name, func(t *testing.T) {
			s := &publicSource{complete: true}
			o := adopt(context.Background(), contextCurrentSource{s}, nil, true)
			before := o.Snapshot()
			ctx, cancel := test.ctx()
			defer cancel()
			observed := o.Observe(ctx)
			if observed.Code != "UNAVAILABLE" || observed.Current || observed.ProductionEnabled {
				t.Errorf("canceled read produced a Source report: %+v", observed)
			}
			if after := o.Snapshot(); after != before || s.retires != 0 || s.closes != 0 {
				t.Errorf("canceled read changed the original owner: %+v, retired=%d closed=%d", after, s.retires, s.closes)
			}
			if current := o.Observe(context.Background()); !current.Current || current != before {
				t.Errorf("later observation could not reuse the same Source: %+v", current)
			}
		})
	}
}

func TestOriginalFailureRemainsTerminalWhenCallerAlsoCanceled(t *testing.T) {
	originalFailure := errors.Join(errors.New("PUBLIC source failure"), context.Canceled)
	s := &publicSource{complete: true, currentErr: originalFailure}
	o := adopt(context.Background(), s, nil, true)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	observed := o.Observe(ctx)
	if observed.Current || observed.Code != "NOT_ADMITTED" || s.retires != 1 || o.first != originalFailure {
		t.Fatalf("original failure was treated as caller-only cancellation: %+v", observed)
	}
	if complete, err := o.Close(context.Background()); !complete || err != nil {
		t.Fatalf("could not release original failed owner: %v %v", complete, err)
	}
}

func TestPendingCloseStaysOwnedAndClientStatusContainsNoErrorText(t *testing.T) {
	s := &publicSource{}
	o := adopt(context.Background(), s, nil, true)
	if complete, err := o.Close(context.Background()); complete || err != nil {
		t.Fatal(complete, err)
	}
	a := o.Snapshot()
	if !a.CleanupPending || a.PhysicalComplete || a.Current || a.Code != "RETIRED" {
		t.Fatal(a)
	}
	s.mu.Lock()
	s.complete = true
	s.mu.Unlock()
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if complete, err := o.Close(ctx); !complete || err != nil {
		t.Fatal(complete, err)
	}
	if causeCode(errors.New("sensitive arbitrary native text")) != "SOURCE_ERROR" {
		t.Fatal("raw error escaped")
	}
}
