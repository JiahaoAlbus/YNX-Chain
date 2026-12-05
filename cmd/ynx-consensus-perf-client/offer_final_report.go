package main

import (
	"math"
	"sort"
)

// offerFinalInput is a projection of an existing result. It does not decide
// whether transaction evidence is valid; the caller supplies the existing gate.
type offerFinalInput struct {
	offered, final          bool
	queueMs, confirmationMs *float64
}

type offerFinalReport struct {
	Planned            int      `json:"planned"`
	Offered            int      `json:"offered"`
	QualifiedFinal     int      `json:"qualifiedFinal"`
	Samples            int      `json:"samples"`
	NotFinal           int      `json:"notFinal"`
	FinalMissingTiming int      `json:"finalMissingOrInvalidTiming"`
	P50                *float64 `json:"p50"`
	P95                *float64 `json:"p95"`
	P99                *float64 `json:"p99"`
	Interpretation     string   `json:"interpretation"`
}

// summarizeOfferFinal reports whole-plan percentiles only when every planned
// row qualified and has both finite, nonnegative timing components. Otherwise
// it preserves the denominator and returns null percentiles.
func summarizeOfferFinal(rows []offerFinalInput) offerFinalReport {
	r := offerFinalReport{Planned: len(rows), Interpretation: "Client offer to observed qualified final; null percentiles indicate no samples or incomplete planned coverage. This is not independent finality."}
	values := make([]float64, 0, len(rows))
	for _, row := range rows {
		if row.offered {
			r.Offered++
		}
		if !row.final {
			r.NotFinal++
			continue
		}
		r.QualifiedFinal++
		if !row.offered || row.queueMs == nil || row.confirmationMs == nil ||
			math.IsNaN(*row.queueMs) || math.IsInf(*row.queueMs, 0) || *row.queueMs < 0 ||
			math.IsNaN(*row.confirmationMs) || math.IsInf(*row.confirmationMs, 0) || *row.confirmationMs < 0 {
			r.FinalMissingTiming++
			continue
		}
		total := *row.queueMs + *row.confirmationMs
		if math.IsInf(total, 0) || math.IsNaN(total) {
			r.FinalMissingTiming++
			continue
		}
		values = append(values, total)
	}
	r.Samples = len(values)
	if len(values) == 0 || len(values) != len(rows) {
		return r
	}
	sort.Float64s(values)
	quantile := func(q float64) *float64 {
		value := values[int(math.Ceil(q*float64(len(values))))-1]
		return &value
	}
	r.P50, r.P95, r.P99 = quantile(.5), quantile(.95), quantile(.99)
	return r
}
