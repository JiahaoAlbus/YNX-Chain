package main

import (
	"context"
	"testing"
	"time"
)

// A paired local timer observation, not a transaction or network benchmark.
func TestReadyCadencePairedTimerObservation(t *testing.T) {
	const ticks = 64
	const interval = time.Millisecond
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for pair := 0; pair < 5; pair++ {
		modes := [2]string{"relative", "bounded-cadence"}
		if pair%2 != 0 {
			modes[0], modes[1] = modes[1], modes[0]
		}
		for _, mode := range modes {
			pacer, err := newReadyOfferPacer(mode, time.Now(), interval)
			if err != nil {
				t.Fatal(err)
			}
			var first, last time.Time
			var maxLateness time.Duration
			origin := pacer.target
			var targets, actuals [ticks]int64
			catchups, resets := 0, 0
			for i := 0; i < ticks; i++ {
				if !waitUntil(ctx, pacer.target) {
					t.Fatalf("pair=%d mode=%s timer wait: %v", pair, mode, ctx.Err())
				}
				now := time.Now()
				targets[i] = pacer.target.Sub(origin).Nanoseconds()
				actuals[i] = now.Sub(origin).Nanoseconds()
				if i == 0 {
					first = now
				}
				last = now
				if lateness := now.Sub(pacer.target); lateness > maxLateness {
					maxLateness = lateness
				}
				catchup, reset := pacer.advance(now)
				if catchup {
					catchups++
				}
				if reset {
					resets++
				}
			}
			t.Logf("pair=%d mode=%s ticks=%d span_ns=%d max_lateness_ns=%d catchups=%d resets=%d target_offsets_ns=%v actual_offsets_ns=%v", pair, mode, ticks, last.Sub(first).Nanoseconds(), maxLateness.Nanoseconds(), catchups, resets, targets, actuals)
		}
	}
}
