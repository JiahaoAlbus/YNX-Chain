package main

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Done is first consulted when the third offer waits for its future schedule.
// At that point the producer has completed the buffered send of the second job.
type queuedDeadlineContext struct {
	context.Context
	deadline time.Time
	queued   chan struct{}
	once     sync.Once
}

func (c *queuedDeadlineContext) Deadline() (time.Time, bool) {
	return c.deadline, true
}
func (c *queuedDeadlineContext) Done() <-chan struct{} {
	c.once.Do(func() { close(c.queued) })
	return c.Context.Done()
}

func TestChainQueuedDeadlineAndCancellation(t *testing.T) {
	for _, notified := range []bool{false, true} {
		name := "deadline_notification_pending"
		if notified {
			name = "cancellation_notified"
		}
		t.Run(name, func(t *testing.T) {
			parent, cancel := context.WithCancel(context.Background())
			defer cancel()
			ctx := &queuedDeadlineContext{Context: parent, deadline: time.Now().Add(350 * time.Millisecond), queued: make(chan struct{})}
			started := make(chan struct{})
			release := make(chan struct{})
			var releaseOnce sync.Once
			defer releaseOnce.Do(func() { close(release) })
			done := make(chan struct{})
			results := []transactionResult{{Status: "not_submitted"}, {Status: "not_submitted"}, {Status: "not_submitted"}}
			var calls [3]atomic.Int32
			var priorError error
			go func() {
				runPacedWorkers(ctx, options{concurrency: 1, observers: 1, offeredRate: 0.5}, time.Now().Add(-3*time.Second), results,
					func(i int) (time.Time, bool) {
						calls[i].Add(1)
						if i == 0 {
							close(started)
							<-release
							results[i].Status = "submission_unknown"
						} else if i == 1 {
							priorError = ctx.Err()
						}
						return time.Time{}, false
					}, func(_ int, accepted <-chan acceptedObservation, completed func(int)) {
						for range accepted {
							completed(1)
						}
					})
				close(done)
			}()
			for _, ready := range []<-chan struct{}{started, ctx.queued} {
				select {
				case <-ready:
				case <-time.After(3 * time.Second):
					t.Fatal("offer or worker barrier timed out")
				}
			}
			if remaining := time.Until(ctx.deadline); remaining <= 0 {
				t.Fatal("deadline elapsed before both jobs were queued")
			} else {
				time.Sleep(remaining)
			}
			if notified {
				cancel()
			}
			releaseOnce.Do(func() { close(release) })
			select {
			case <-done:
			case <-time.After(3 * time.Second):
				t.Fatal("workers did not finish")
			}
			if calls[0].Load() != 1 || results[0].Status != "submission_unknown" || results[1].Status != "not_submitted" || results[1].OfferedAt == nil {
				t.Fatalf("unexpected offered or unknown status: calls=%d status=%s,%s", calls[0].Load(), results[0].Status, results[1].Status)
			}
			if calls[2].Load() != 0 || results[2].Status != "not_submitted" {
				t.Fatalf("third input submitted: calls=%d status=%s", calls[2].Load(), results[2].Status)
			}
			if notified {
				if calls[1].Load() != 1 || priorError != context.Canceled {
					t.Fatalf("notified cancellation lost: calls=%d err=%v", calls[1].Load(), priorError)
				}
			} else if calls[1].Load() != 0 || results[2].OfferedAt == nil {
				t.Fatalf("queued work submitted or third offer missing: calls=%d offered=%v", calls[1].Load(), results[2].OfferedAt != nil)
			}
		})
	}
}
