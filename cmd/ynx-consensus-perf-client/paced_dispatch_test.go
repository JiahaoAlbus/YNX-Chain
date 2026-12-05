package main

import (
	"context"
	"sync/atomic"
	"testing"
	"time"
)

// The callback is a local substitute: this checks queue ownership and does not
// assert when an HTTP request reaches a node.
func TestPacedDispatchCancellationPreservesUnsubmitted(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	pacer, err := newSubmitDispatchPacer(time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	results := make([]transactionResult, 8)
	for i := range results {
		results[i].Status = "not_submitted"
	}
	started := make(chan int, 1)
	done := make(chan pacedStatistics, 1)
	retired := false
	defer func() {
		cancel()
		if !retired {
			select {
			case <-done:
			case <-time.After(time.Second):
				t.Error("worker retirement is unknown")
			}
		}
	}()
	var calls, observations atomic.Int64
	go func() {
		done <- runPacedWorkersDispatch(ctx, options{concurrency: 4, observers: 1, offeredRate: 2048}, time.Now().Add(-time.Second), results, pacer,
			func(i int) (time.Time, bool) {
				calls.Add(1)
				at := time.Now()
				results[i].Status = "submission_unknown"
				started <- i
				<-ctx.Done()
				return at, false
			}, func(_ int, accepted <-chan acceptedObservation, completed func(int)) {
				for range accepted {
					observations.Add(1)
					completed(1)
				}
			})
	}()
	var first int
	select {
	case first = <-started:
	case <-ctx.Done():
		t.Fatal("first fake submission did not start")
	}
	// The first acquire releases its gate before entering the callback. An
	// empty gate now means another worker actually owns it and is waiting for
	// the next permit, rather than merely having unoffered work.
	for len(pacer.gate) != 0 {
		select {
		case <-ctx.Done():
			t.Fatal("no additional worker reached the permit gate")
		case <-time.After(time.Millisecond):
		}
	}
	cancel()
	var stats pacedStatistics
	select {
	case stats = <-done:
		retired = true
	case <-time.After(time.Second):
		t.Fatal("workers did not retire after cancellation")
	}
	if calls.Load() != 1 || observations.Load() != 0 || results[first].Status != "submission_unknown" || stats.PeakAwaitingSubmission < 1 {
		t.Fatalf("unknown submission was retried or observed: calls=%d observations=%d status=%s", calls.Load(), observations.Load(), results[first].Status)
	}
	for i, result := range results {
		if i != first && result.Status != "not_submitted" {
			t.Fatalf("unpermitted row %d changed status: %s", i, result.Status)
		}
	}
}

func TestPacedDispatchUnknownNotRetriedOrObserved(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	pacer, err := newSubmitDispatchPacer(time.Millisecond)
	if err != nil {
		t.Fatal(err)
	}
	results := make([]transactionResult, 2)
	var calls [2]atomic.Int64
	var observations atomic.Int64
	runPacedWorkersDispatch(ctx, options{concurrency: 1, observers: 1, offeredRate: 2048}, time.Now().Add(-time.Second), results, pacer,
		func(i int) (time.Time, bool) {
			calls[i].Add(1)
			return time.Now(), i == 1
		}, func(_ int, accepted <-chan acceptedObservation, completed func(int)) {
			for row := range accepted {
				if row.index != 1 {
					t.Errorf("unknown submission observed: %d", row.index)
				}
				observations.Add(1)
				completed(1)
			}
		})
	if calls[0].Load() != 1 || calls[1].Load() != 1 || observations.Load() != 1 {
		t.Fatalf("unexpected retries or observations: %d %d %d", calls[0].Load(), calls[1].Load(), observations.Load())
	}
}

func TestPacedDispatchReusesPermitClockAcrossRounds(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	const interval = 10 * time.Millisecond
	pacer, err := newSubmitDispatchPacer(interval)
	if err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int64
	runRound := func() time.Time {
		t.Helper()
		results := make([]transactionResult, 1)
		runPacedWorkersDispatch(ctx, options{concurrency: 1, observers: 1, offeredRate: 2048}, time.Now().Add(-time.Second), results, pacer,
			func(int) (time.Time, bool) {
				calls.Add(1)
				return time.Now(), false
			}, func(_ int, accepted <-chan acceptedObservation, completed func(int)) {
				for range accepted {
					t.Error("unknown submission reached observation")
					completed(1)
				}
			})
		return pacer.last
	}
	first, second := runRound(), runRound()
	if ctx.Err() != nil || calls.Load() != 2 || first.IsZero() || second.Sub(first) < interval {
		t.Fatalf("shared eligibility clock not retained: calls=%d gap=%s err=%v", calls.Load(), second.Sub(first), ctx.Err())
	}
}
