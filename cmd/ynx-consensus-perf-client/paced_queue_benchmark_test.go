package main

import (
	"context"
	"sync/atomic"
	"testing"
	"time"
)

// BenchmarkPacedObservationQueues measures local queue allocation and drain;
// callbacks do no network, verification, or finality work.
func BenchmarkPacedObservationQueues(b *testing.B) {
	const count = 2048
	results := make([]transactionResult, count)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		var observed atomic.Int64
		runPacedWorkers(context.Background(), options{concurrency: 4, observers: 4, offeredRate: 2048}, time.Now().Add(-2*time.Second), results,
			func(int) (time.Time, bool) { return time.Now(), true },
			func(_ int, accepted <-chan acceptedObservation, completed func(int)) {
				for range accepted {
					observed.Add(1)
					completed(1)
				}
			})
		if got := observed.Load(); got != count {
			b.Fatalf("observed=%d, want %d", got, count)
		}
	}
}
