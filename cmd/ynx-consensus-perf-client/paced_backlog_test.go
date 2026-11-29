package main

import (
	"context"
	"sync/atomic"
	"testing"
	"time"
)

// waitUntil checks Err twice for every due or completed target. Park at the
// fourth offer, after the first three offers have entered the actual queue.
type pacedOfferBarrier struct {
	context.Context
	calls  atomic.Int32
	parked chan struct{}
	resume chan struct{}
}

func (c *pacedOfferBarrier) Err() error {
	if c.calls.Add(1) == 7 {
		close(c.parked)
		select {
		case <-c.resume:
		case <-c.Context.Done():
		}
	}
	return c.Context.Err()
}

// This exercises the ordinary-round worker with fake submissions only. It
// does not exercise ready-pool verification, the network, or finality.
func TestPacedWorkerQueuedOffersDrainAfterBlockedSubmit(t *testing.T) {
	base, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	ctx := &pacedOfferBarrier{Context: base, parked: make(chan struct{}), resume: make(chan struct{})}
	firstStarted := make(chan struct{})
	releaseFirst := make(chan struct{})
	thirdStarted := make(chan struct{})
	done := make(chan pacedStatistics, 1)
	retired := false
	defer func() {
		cancel()
		if !retired {
			select {
			case <-done:
			case <-time.After(time.Second):
				t.Error("paced worker retirement is unknown after cancellation")
			}
		}
	}()
	var starts [4]time.Time
	var calls [4]atomic.Int32
	var observed atomic.Int32
	results := make([]transactionResult, len(starts))
	go func() {
		done <- runPacedWorkers(ctx, options{concurrency: 1, observers: 1, offeredRate: 20}, time.Now().Add(-time.Millisecond), results,
			func(index int) (time.Time, bool) {
				calls[index].Add(1)
				starts[index] = time.Now()
				if index == 0 {
					close(firstStarted)
					select {
					case <-releaseFirst:
					case <-base.Done():
					}
				}
				if index == 2 {
					close(thirdStarted)
				}
				return starts[index], false
			}, func(_ int, accepted <-chan acceptedObservation, completed func(int)) {
				for range accepted {
					observed.Add(1)
					completed(1)
				}
			})
	}()
	for _, ready := range []<-chan struct{}{firstStarted, ctx.parked} {
		select {
		case <-ready:
		case <-base.Done():
			t.Fatal("worker or queued-offer barrier timed out")
		}
	}
	close(releaseFirst)
	select {
	case <-thirdStarted:
	case <-base.Done():
		t.Fatal("queued work did not drain")
	}
	close(ctx.resume)
	select {
	case stats := <-done:
		retired = true
		if stats.PeakAwaitingSubmission < 2 || observed.Load() != 0 {
			t.Fatalf("unexpected queue or observation counts: %+v observed=%d", stats, observed.Load())
		}
		for i, at := range starts {
			if at.IsZero() || calls[i].Load() != 1 || results[i].OfferedAt == nil || results[i].QueueDelayMs == nil {
				t.Fatalf("missing fake submission or offer timing at %d", i)
			}
		}
		t.Logf("queued fake callbacks 1→2 gap=%s; configured offer interval=50ms", starts[2].Sub(starts[1]))
	case <-base.Done():
		t.Fatal("paced workers failed to retire")
	}
}
