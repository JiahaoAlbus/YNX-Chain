package main

import (
	"context"
	"fmt"
	"sync/atomic"
	"testing"
	"time"
)

type jobOfferLimitContext struct{ remaining int }

func (c *jobOfferLimitContext) Deadline() (time.Time, bool) { return time.Time{}, false }
func (c *jobOfferLimitContext) Done() <-chan struct{}       { return nil }
func (c *jobOfferLimitContext) Err() error {
	if c.remaining <= 0 {
		return context.Canceled
	}
	c.remaining--
	return nil
}
func (c *jobOfferLimitContext) Value(any) any { return nil }
func TestPacedJobOfferSnapshotAndUniqueIndices(t *testing.T) {
	const total = 2048
	for _, workers := range []int{1, 4} {
		for _, limit := range []int{0, 1, 7, 8, 9, 128, total} {
			t.Run(fmt.Sprintf("workers-%d/offered-%d", workers, limit), func(t *testing.T) {
				results := make([]transactionResult, total)
				for i := range results {
					results[i].Status = "not_submitted"
				}
				seen := make([]atomic.Int32, total)
				observed := make([]atomic.Int32, total)
				ctx := &jobOfferLimitContext{remaining: 2 * limit}
				runPacedWorkers(ctx, options{concurrency: workers, observers: 3, offeredRate: 2048}, time.Now().Add(-2*time.Second), results,
					func(i int) (time.Time, bool) {
						seen[i].Add(1)
						before := results[i].offerMonotonic
						if before.IsZero() {
							t.Errorf("missing producer timestamp at %d", i)
						}
						results[i].offerMonotonic = before.Add(-time.Hour)
						if i%3 == 0 {
							results[i].Status = "submission_unknown"
							return time.Time{}, false
						}
						if i%3 == 1 {
							results[i].Status = "submission_unknown"
							return before.Add(13 * time.Millisecond), false
						}
						results[i].Status = "accepted"
						return before.Add(29 * time.Millisecond), true
					},
					func(worker int, q <-chan acceptedObservation, done func(int)) {
						for item := range q {
							if item.index%3 != worker {
								t.Errorf("wrong lane: %d", item.index)
							}
							observed[item.index].Add(1)
							done(1)
						}
					})
				delays := map[*float64]bool{}
				for i, row := range results {
					if i >= limit {
						if seen[i].Load() != 0 || observed[i].Load() != 0 || row.Status != "not_submitted" || row.QueueDelayMs != nil || !row.offerMonotonic.IsZero() {
							t.Fatalf("unoffered %d changed", i)
						}
						continue
					}
					if seen[i].Load() != 1 {
						t.Fatalf("submit count at %d: %d", i, seen[i].Load())
					}
					if i%3 == 2 {
						if observed[i].Load() != 1 || row.Status != "accepted" {
							t.Fatalf("accepted observation at %d", i)
						}
					} else if observed[i].Load() != 0 || row.Status != "submission_unknown" {
						t.Fatalf("unknown observed at %d", i)
					}
					if i%3 == 0 {
						if row.QueueDelayMs != nil {
							t.Fatalf("zero start has delay at %d", i)
						}
						continue
					}
					want := 13.0
					if i%3 == 2 {
						want = 29
					}
					if row.QueueDelayMs == nil || *row.QueueDelayMs != want {
						t.Fatalf("delay at %d = %v, want %v", i, row.QueueDelayMs, want)
					}
					if delays[row.QueueDelayMs] {
						t.Fatalf("delay pointer reused at %d", i)
					}
					delays[row.QueueDelayMs] = true
				}
			})
		}
	}
}
