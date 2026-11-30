package main

import (
	"context"
	"testing"
	"time"
)

// This measures only the local pacing wait; it does not submit transactions.
func BenchmarkPacedWaitUntil(b *testing.B) {
	ctx := context.Background()
	for _, tc := range []struct {
		name  string
		delay time.Duration
	}{
		{"already_due", -time.Nanosecond},
		{"one_millisecond", time.Millisecond},
	} {
		b.Run(tc.name, func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				if !waitUntil(ctx, time.Now().Add(tc.delay)) {
					b.Fatal("uncancelled wait unexpectedly stopped")
				}
			}
		})
	}
}

func BenchmarkPacedWaitUntilReused(b *testing.B) {
	ctx := context.Background()
	for _, tc := range []struct {
		name  string
		delay time.Duration
	}{
		{"already_due", -time.Nanosecond},
		{"one_millisecond", time.Millisecond},
	} {
		b.Run(tc.name, func(b *testing.B) {
			var w pacedOfferWaiter
			defer w.close()
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				if !w.wait(ctx, time.Now().Add(tc.delay)) {
					b.Fatal("uncancelled wait unexpectedly stopped")
				}
			}
		})
	}
}
