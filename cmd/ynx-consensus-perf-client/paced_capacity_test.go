package main

import (
	"context"
	"sync/atomic"
	"testing"
	"time"
)

func TestPacedObservationQueueCapacityAndDrain(t *testing.T) {
	cases := []struct{ count, observers int }{{0, 4}, {1, 4}, {3, 2}, {5, 3}, {8, 4}, {9, 1}, {2048, 4}}
	for _, tc := range cases {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		release := make(chan struct{})
		expected := make([]int, tc.observers)
		for index := range tc.count {
			expected[index%tc.observers]++
		}
		capacities := make([]int, tc.observers)
		depths := make([]int, tc.observers)
		seen := make([]atomic.Int32, tc.count)
		var submissions atomic.Int32
		var filledLanes atomic.Int32
		var wrongLane atomic.Int32
		var timedOut atomic.Bool
		waitForEnqueue := func(queue <-chan acceptedObservation, want int) bool {
			ticker := time.NewTicker(time.Millisecond)
			defer ticker.Stop()
			for len(queue) < want {
				select {
				case <-ticker.C:
				case <-ctx.Done():
					return false
				}
			}
			return true
		}
		stats := runPacedWorkers(ctx, options{concurrency: 4, observers: tc.observers, offeredRate: 2048}, time.Now().Add(-2*time.Second), make([]transactionResult, tc.count),
			func(int) (time.Time, bool) {
				submissions.Add(1)
				return time.Now(), true
			},
			func(worker int, accepted <-chan acceptedObservation, completed func(int)) {
				capacities[worker] = cap(accepted)
				// Keep every observer parked until all lanes have received
				// their expected offers. On timeout, drain to retire the workers.
				if waitForEnqueue(accepted, expected[worker]) {
					depths[worker] = len(accepted)
					if filledLanes.Add(1) == int32(tc.observers) {
						close(release)
					}
					select {
					case <-release:
					case <-ctx.Done():
						timedOut.Store(true)
					}
				} else {
					timedOut.Store(true)
				}
				for job := range accepted {
					if job.index%tc.observers != worker {
						wrongLane.Add(1)
					}
					seen[job.index].Add(1)
					completed(1)
				}
			})
		if timedOut.Load() || ctx.Err() != nil {
			t.Fatalf("count=%d observers=%d: queues did not fill and drain before deadline", tc.count, tc.observers)
		}
		if got := submissions.Load(); got != int32(tc.count) {
			t.Fatalf("submissions=%d, want %d", got, tc.count)
		}
		if got := wrongLane.Load(); got != 0 {
			t.Fatalf("%d observations reached the wrong lane", got)
		}
		total := 0
		for worker, capacity := range capacities {
			want := expected[worker]
			if capacity != want {
				t.Fatalf("worker %d capacity=%d, want %d", worker, capacity, want)
			}
			if depths[worker] != want {
				t.Fatalf("worker %d before drain: queued=%d, want %d", worker, depths[worker], want)
			}
			total += capacity
		}
		if total != tc.count {
			t.Fatalf("total capacity=%d, want %d", total, tc.count)
		}
		for index := range seen {
			if got := seen[index].Load(); got != 1 {
				t.Fatalf("index %d observed %d times", index, got)
			}
		}
		if stats.PeakAwaitingObservation != int64(tc.count) {
			t.Fatalf("peak accepted before drain=%d, want %d", stats.PeakAwaitingObservation, tc.count)
		}
	}
}
