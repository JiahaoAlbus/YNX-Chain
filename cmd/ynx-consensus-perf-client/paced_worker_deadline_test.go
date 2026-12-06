package main

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// delayedDeadlineContext models a deadline that has passed before the
// cancellation notification reaches workers. The separate parent bounds the
// test and lets all goroutines retire even if the assertion fails.
type delayedDeadlineContext struct {
	context.Context
	deadline time.Time
	reads    atomic.Int32
	queued   chan struct{}
	once     sync.Once
}

func (c *delayedDeadlineContext) Deadline() (time.Time, bool) {
	if c.reads.Add(1) >= 4 {
		c.once.Do(func() { close(c.queued) })
	}
	return c.deadline, true
}

// This checks ordinary-round workers with fake submissions, not network IO or
// ready-pool. The first callback has an unknown outcome and is never retried.
func TestPacedQueuedWorkerRejectsElapsedDeadline(t *testing.T) {
	parent, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	ctx := &delayedDeadlineContext{Context: parent, deadline: time.Now().Add(300 * time.Millisecond), queued: make(chan struct{})}
	firstStarted := make(chan struct{})
	releaseFirst := make(chan struct{})
	var release sync.Once
	defer release.Do(func() { close(releaseFirst) })
	done := make(chan pacedStatistics, 1)
	results := []transactionResult{{Status: "not_submitted"}, {Status: "not_submitted"}}
	var calls [2]atomic.Int32
	var observed atomic.Int32
	go func() {
		done <- runPacedWorkers(ctx, options{concurrency: 1, observers: 1, offeredRate: 2048}, time.Now().Add(-time.Second), results,
			func(i int) (time.Time, bool) {
				calls[i].Add(1)
				if i == 0 {
					close(firstStarted)
					select {
					case <-releaseFirst:
					case <-parent.Done():
					}
					results[i].Status = "submission_unknown"
				}
				return time.Now(), false
			}, func(_ int, accepted <-chan acceptedObservation, completed func(int)) {
				for range accepted {
					observed.Add(1)
					completed(1)
				}
			})
	}()
	for _, ready := range []<-chan struct{}{firstStarted, ctx.queued} {
		select {
		case <-ready:
		case <-parent.Done():
			t.Fatal("worker or second-offer barrier timed out")
		}
	}
	if remaining := time.Until(ctx.deadline); remaining > 0 {
		timer := time.NewTimer(remaining)
		select {
		case <-timer.C:
		case <-parent.Done():
			timer.Stop()
			t.Fatal("deadline wait timed out")
		}
	}
	release.Do(func() { close(releaseFirst) })
	select {
	case <-done:
	case <-parent.Done():
		t.Fatal("workers did not retire")
	}
	if results[1].OfferedAt == nil {
		t.Fatal("second input was not offered before checking the queued worker")
	}
	if calls[0].Load() != 1 || calls[1].Load() != 0 || observed.Load() != 0 || results[0].Status != "submission_unknown" || results[1].Status != "not_submitted" {
		t.Fatalf("late worker changed outcome: calls=%d,%d observed=%d statuses=%s,%s", calls[0].Load(), calls[1].Load(), observed.Load(), results[0].Status, results[1].Status)
	}
}

func TestPacedQueuedWorkerKeepsNotifiedCancellation(t *testing.T) {
	parent, cancel := context.WithCancel(context.Background())
	defer cancel()
	ctx := &delayedDeadlineContext{Context: parent, deadline: time.Now().Add(300 * time.Millisecond), queued: make(chan struct{})}
	firstStarted := make(chan struct{})
	releaseFirst := make(chan struct{})
	var release sync.Once
	defer release.Do(func() { close(releaseFirst) })
	done := make(chan struct{})
	results := []transactionResult{{Status: "not_submitted"}, {Status: "not_submitted"}}
	var calls [2]atomic.Int32
	var beforeSubmission error
	go func() {
		runPacedWorkers(ctx, options{concurrency: 1, observers: 1, offeredRate: 2048}, time.Now().Add(-time.Second), results,
			func(i int) (time.Time, bool) {
				calls[i].Add(1)
				if i == 0 {
					close(firstStarted)
					select {
					case <-releaseFirst:
					case <-parent.Done():
					}
					results[i].Status = "submission_unknown"
				} else {
					// The production callback records ctx.Err before any RPC.
					beforeSubmission = ctx.Err()
				}
				return time.Time{}, false
			}, func(_ int, accepted <-chan acceptedObservation, completed func(int)) {
				for range accepted {
					t.Error("unexpected observation")
					completed(1)
				}
			})
		close(done)
	}()
	watchdog := time.NewTimer(5 * time.Second)
	defer watchdog.Stop()
	for _, ready := range []<-chan struct{}{firstStarted, ctx.queued} {
		select {
		case <-ready:
		case <-watchdog.C:
			t.Fatal("worker or second-offer barrier timed out")
		}
	}
	if remaining := time.Until(ctx.deadline); remaining > 0 {
		timer := time.NewTimer(remaining)
		select {
		case <-timer.C:
		case <-watchdog.C:
			timer.Stop()
			t.Fatal("deadline wait timed out")
		}
	}
	cancel()
	release.Do(func() { close(releaseFirst) })
	select {
	case <-done:
	case <-watchdog.C:
		t.Fatal("workers did not retire")
	}
	if results[1].OfferedAt == nil || calls[0].Load() != 1 || calls[1].Load() != 1 || beforeSubmission != context.Canceled || results[0].Status != "submission_unknown" || results[1].Status != "not_submitted" {
		t.Fatalf("notified cancellation changed: calls=%d,%d err=%v statuses=%s,%s", calls[0].Load(), calls[1].Load(), beforeSubmission, results[0].Status, results[1].Status)
	}
}
