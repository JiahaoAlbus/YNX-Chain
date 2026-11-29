package main

import (
	"context"
	"errors"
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
	// A plan can fit the originally configured timeout yet no longer fit after
	// setup. These contexts only exercise time budgeting, without any sender.
	if err := validateOfferPlan("ready-pool", 2, 2, 2048, .6, 10*time.Second); err != nil {
		t.Fatalf("configured timeout rejected a five-second plan: %v", err)
	}
	if err := validateReadyRemainingOfferSpan(2, 2, .6, time.Second); err == nil || err.Error() != "remaining timeout cannot fit ready-pool offering span" {
		t.Fatalf("infeasible remaining budget accepted: %v", err)
	}
	if err := validateReadyRemainingOfferSpan(2, 2, .6, 5*time.Second-2*time.Nanosecond); err == nil {
		t.Fatal("equal deadline accepted")
	}
	if err := validateReadyRemainingOfferSpan(2, 2, .6, 5*time.Second-time.Nanosecond); err != nil {
		t.Fatalf("strictly earlier last offer rejected: %v", err)
	}
	if err := validateReadyRemainingOfferSpan(2, 2, .6, 0); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("zero remaining time lost deadline cause: %v", err)
	}
	short, cancelShort := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancelShort()
	if err := validateReadyRemainingOfferPlan(short, 2, 2, .15); err == nil || err.Error() != "remaining timeout cannot fit ready-pool offering span" {
		t.Fatalf("context's remaining budget was ignored: %v", err)
	}
	long, cancelLong := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancelLong()
	if err := validateReadyRemainingOfferPlan(long, 2, 2, .15); err != nil {
		t.Fatalf("sufficient remaining budget rejected: %v", err)
	}
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if err := validateReadyRemainingOfferPlan(cancelled, 2, 2, .6); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled context lost its first cause: %v", err)
	}
	expired, cancelExpired := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
	defer cancelExpired()
	if err := validateReadyRemainingOfferPlan(expired, 2, 2, .6); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("expired context lost its first cause: %v", err)
	}
	if err := validateReadyRemainingOfferPlan(context.Background(), 2, 2, .6); err == nil || err.Error() != "ready-pool deadline missing" {
		t.Fatalf("missing deadline accepted: %v", err)
	}
}
