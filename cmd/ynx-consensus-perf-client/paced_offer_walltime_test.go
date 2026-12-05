package main

import (
	"context"
	"fmt"
	"testing"
	"time"
)

// Only the offer producer reads this context: the fake submitter below does
// not use it, and these cases run without the optional dispatch pacer.
type offerWallTimeTestContext struct{ remainingChecks int }

func (c *offerWallTimeTestContext) Deadline() (time.Time, bool) { return time.Time{}, false }
func (c *offerWallTimeTestContext) Done() <-chan struct{}       { return nil }
func (c *offerWallTimeTestContext) Err() error {
	if c.remainingChecks == 0 {
		return context.Canceled
	}
	c.remainingChecks--
	return nil
}
func (c *offerWallTimeTestContext) Value(any) any { return nil }

func TestPacedOfferWallTimesRemainDistinctAcrossChunks(t *testing.T) {
	const count = 40
	for _, offered := range []int{0, 1, 8, 9, 16, 17, count} {
		t.Run(fmt.Sprint(offered), func(t *testing.T) {
			ctx := &offerWallTimeTestContext{remainingChecks: 2 * offered}
			results := make([]transactionResult, count)
			started := time.Now().Add(-time.Second)
			submitted := 0
			runPacedWorkers(ctx, options{concurrency: 1, observers: 1, offeredRate: 2048}, started, results,
				func(int) (time.Time, bool) { submitted++; return time.Time{}, false },
				func(_ int, accepted <-chan acceptedObservation, complete func(int)) {
					for range accepted {
						complete(1)
					}
				})
			if submitted != offered {
				t.Fatalf("submitted %d, want %d", submitted, offered)
			}
			seen := make(map[*time.Time]bool, 2*offered)
			for index, row := range results {
				if index >= offered {
					if row.OfferedAt != nil || row.ScheduledAt != nil || !row.offerMonotonic.IsZero() {
						t.Fatalf("unoffered row %d has timestamps", index)
					}
					continue
				}
				if row.OfferedAt == nil || row.ScheduledAt == nil {
					t.Fatalf("offered row %d has missing timestamp", index)
				}
				want := started.Add(time.Duration(float64(index) * float64(time.Second) / 2048)).UTC()
				if row.OfferedAt.Location() != time.UTC || row.ScheduledAt.Location() != time.UTC ||
					*row.OfferedAt != row.offerMonotonic.UTC() || *row.ScheduledAt != want {
					t.Fatalf("offered row %d has incorrect wall-clock timestamps", index)
				}
				for _, stamp := range []*time.Time{row.OfferedAt, row.ScheduledAt} {
					if seen[stamp] {
						t.Fatalf("timestamp pointer reused at row %d", index)
					}
					seen[stamp] = true
				}
			}
		})
	}
}
