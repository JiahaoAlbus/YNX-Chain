package main

import (
	"testing"
	"time"
)

func TestDispatchPlanUsesAllRoundPermits(t *testing.T) {
	for _, tc := range []struct {
		name              string
		senders, rounds   int
		interval, timeout time.Duration
		wantErr           bool
	}{
		{"single_immediate", 1, 1, time.Hour, time.Second, false},
		{"one_sender_32_rounds", 1, 32, time.Second, 30 * time.Second, true},
		{"two_by_two_below_deadline", 2, 2, 100 * time.Millisecond, 300*time.Millisecond + 1, false},
		{"two_by_two_at_deadline", 2, 2, 100 * time.Millisecond, 300 * time.Millisecond, true},
		{"rounded_interval_crosses_deadline", 2, 2, 100*time.Millisecond + 1, 300*time.Millisecond + 1, true},
		{"invalid_zero_interval", 1, 1, 0, time.Second, true},
		{"too_many_rows", 2, 1025, time.Nanosecond, time.Second, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := validateDispatchPlan(tc.interval, tc.senders, tc.rounds, 2048, tc.timeout)
			if (err != nil) != tc.wantErr {
				t.Fatalf("validate dispatch plan: %v, want error=%v", err, tc.wantErr)
			}
		})
	}
}
