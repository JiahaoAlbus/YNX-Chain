package main

import (
	"math"
	"testing"
	"time"
)

func TestReadyPacingOfferPlanSpan(t *testing.T) {
	for _, row := range []struct {
		name, mode      string
		senders, rounds int
		rate            float64
		timeout         time.Duration
		wantError       bool
	}{
		{"single sender reaches deadline", "ready-pool", 1, 2, 0.05, 20 * time.Second, true},
		{"single sender below deadline", "ready-pool", 1, 2, 0.1, 20 * time.Second, false},
		{"four senders all rounds counted", "ready-pool", 4, 3, 1, 10 * time.Second, true},
		{"four senders fit", "ready-pool", 4, 3, 2, 10 * time.Second, false},
		{"nanosecond truncation fits", "ready-pool", 1, 4, 3, time.Second, false},
		{"nanosecond truncation equals deadline", "ready-pool", 1, 4, 3, time.Second - time.Nanosecond, true},
		{"tiny rate overflows duration", "ready-pool", 1, 2, math.SmallestNonzeroFloat64, 20 * time.Second, true},
		{"round barriers retain original bound", "rounds", 4, 3, 1, 10 * time.Second, false},
		{"closed loop retains original bound", "rounds", 4, 3, 0, time.Second, false},
	} {
		err := validateOfferPlanSpan(row.mode, row.senders, row.rounds, row.rate, row.timeout)
		if (err != nil) != row.wantError {
			t.Errorf("%s: got %v, want error %t", row.name, err, row.wantError)
		}
	}
	// For plans already beyond the original input cap, retain the original
	// first error: the old per-round span check precedes the count rejection.
	if err := validateOfferPlan("ready-pool", 1025, 2, 2048, 2048, time.Second+300*time.Microsecond); err == nil || err.Error() != "total round transactions exceed bounded input limit" {
		t.Fatalf("oversized plan count first cause: %v", err)
	}
	if err := validateOfferPlan("ready-pool", 1025, 2, 2048, 2048, time.Second); err == nil || err.Error() != "planned offering span cannot fit the complete configured timeout" {
		t.Fatalf("oversized plan span first cause: %v", err)
	}
}
