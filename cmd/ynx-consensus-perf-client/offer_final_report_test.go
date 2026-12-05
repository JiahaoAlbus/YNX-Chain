package main

import (
	"encoding/json"
	"math"
	"testing"
)

func TestOfferFinalUsesPerRowTotalsAndCompletePlan(t *testing.T) {
	zero, hundred := 0.0, 100.0
	rows := []offerFinalInput{
		{offered: true, final: true, queueMs: &zero, confirmationMs: &hundred},
		{offered: true, final: true, queueMs: &hundred, confirmationMs: &zero},
	}
	got := summarizeOfferFinal(rows)
	if got.Planned != 2 || got.Offered != 2 || got.QualifiedFinal != 2 || got.Samples != 2 || got.NotFinal != 0 || got.FinalMissingTiming != 0 || got.P50 == nil || got.P95 == nil || got.P99 == nil || *got.P50 != 100 || *got.P95 != 100 || *got.P99 != 100 {
		t.Fatalf("per-row totals differ: %+v", got)
	}
	rows[1].final = false
	got = summarizeOfferFinal(rows)
	if got.Samples != 1 || got.NotFinal != 1 || got.P50 != nil || got.P95 != nil || got.P99 != nil {
		t.Fatalf("incomplete plan exposed whole-plan percentiles: %+v", got)
	}
}

func TestOfferFinalRejectsMissingAndInvalidTiming(t *testing.T) {
	zero, negative, nan, infinity, huge := 0.0, -1.0, math.NaN(), math.Inf(1), math.MaxFloat64
	rows := []offerFinalInput{
		{offered: false, final: true, queueMs: &zero, confirmationMs: &zero},
		{offered: true, final: true, confirmationMs: &zero},
		{offered: true, final: true, queueMs: &negative, confirmationMs: &zero},
		{offered: true, final: true, queueMs: &nan, confirmationMs: &zero},
		{offered: true, final: true, queueMs: &zero, confirmationMs: &infinity},
		{offered: true, final: true, queueMs: &huge, confirmationMs: &huge},
	}
	got := summarizeOfferFinal(rows)
	if got.Planned != 6 || got.Offered != 5 || got.QualifiedFinal != 6 || got.FinalMissingTiming != 6 || got.Samples != 0 || got.P95 != nil {
		t.Fatalf("invalid timing counted: %+v", got)
	}
	empty := summarizeOfferFinal(nil)
	if empty.Planned != 0 || empty.P50 != nil || empty.P95 != nil || empty.P99 != nil {
		t.Fatalf("empty plan has percentiles: %+v", empty)
	}
}

func TestOfferFinalJSONPreservesIncompletePlan(t *testing.T) {
	zero := 0.0
	report := summarizeOfferFinal([]offerFinalInput{
		{offered: true, final: true, queueMs: &zero, confirmationMs: &zero},
		{offered: true},
	})
	raw, err := json.Marshal(report)
	if err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"p50", "p95", "p99"} {
		value, ok := decoded[key]
		if !ok || value != nil {
			t.Fatalf("%s must be present and null for an incomplete plan: %s", key, raw)
		}
	}
	if decoded["planned"] != float64(2) || decoded["samples"] != float64(1) || decoded["notFinal"] != float64(1) {
		t.Fatalf("plan denominator or missing count lost: %s", raw)
	}
}
