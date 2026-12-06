package main

import (
	"math"
	"testing"
)

func TestSubmitWorkerOptionsOnlyAllowPacedRounds(t *testing.T) {
	cases := []struct {
		enabled, pq bool
		mode        string
		rate        float64
		wantError   bool
	}{
		{false, true, "ready-pool", 0, false},
		{true, false, "", 1, false},
		{true, false, "rounds", 2048, false},
		{true, true, "rounds", 1, true},
		{true, false, "ready-pool", 1, true},
		{true, false, "rounds", 0, true},
		{true, false, "rounds", math.NaN(), true},
		{true, false, "rounds", math.Inf(1), true},
	}
	for _, tc := range cases {
		err := validateSubmitWorkerOptions(tc.enabled, tc.pq, tc.mode, tc.rate)
		if (err != nil) != tc.wantError {
			t.Fatalf("enabled=%v pq=%v mode=%q rate=%g: %v", tc.enabled, tc.pq, tc.mode, tc.rate, err)
		}
	}
}
