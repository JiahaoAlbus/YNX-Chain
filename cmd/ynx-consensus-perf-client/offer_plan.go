package main

import (
	"context"
	"errors"
	"math"
	"time"
)

// Preserve the original span-before-count first error for oversized plans.
func validateOfferPlan(mode string, senders, rounds, maxRecords int, rate float64, timeout time.Duration) error {
	oversized := senders*rounds > maxRecords
	spanMode := mode
	if oversized {
		spanMode = "rounds"
	}
	if err := validateOfferPlanSpan(spanMode, senders, rounds, rate, timeout); err != nil {
		return err
	}
	if oversized {
		return errors.New("total round transactions exceed bounded input limit")
	}
	return nil
}

// The timeout starts before preparation. Recheck the ready-pool lower bound
// against the time left, without treating that bound as a completion promise.
func validateReadyRemainingOfferPlan(ctx context.Context, senders, rounds int, rate float64) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	deadline, ok := ctx.Deadline()
	if !ok {
		return errors.New("ready-pool deadline missing")
	}
	return validateReadyRemainingOfferSpan(senders, rounds, rate, time.Until(deadline))
}

func validateReadyRemainingOfferSpan(senders, rounds int, rate float64, remaining time.Duration) error {
	if remaining <= 0 {
		return context.DeadlineExceeded
	}
	if err := validateOfferPlanSpan("ready-pool", senders, rounds, rate, remaining); err != nil {
		return errors.New("remaining timeout cannot fit ready-pool offering span")
	}
	return nil
}

// Caller has already validated options and decoded a bounded nonempty fixture.
// This necessary scheduling bound excludes setup and finality wait time.
func validateOfferPlanSpan(mode string, senders, rounds int, rate float64, timeout time.Duration) error {
	if rate <= 0 {
		return nil
	}
	if mode != "ready-pool" {
		// Preserve the existing per-round barrier estimate.
		if float64(rounds*(senders-1))/rate >= timeout.Seconds() {
			return errors.New("planned offering span cannot fit the complete configured timeout")
		}
		return nil
	}
	// Ready-pool uses one schedule across all rounds, with the same
	// nanosecond truncation as the actual sender's time.Duration interval.
	intervals := rounds*senders - 1
	intervalNs := float64(time.Second) / rate
	if math.IsInf(intervalNs, 0) || intervalNs >= float64(math.MaxInt64) {
		return errors.New("planned offering span cannot fit the complete configured timeout")
	}
	interval := int64(time.Duration(intervalNs))
	// Compute ceil(timeout/intervals) rather than multiplying durations;
	// validated inputs bound timeout to 30s and intervals to <65536.
	deadlineNs := timeout.Nanoseconds()
	count := int64(intervals)
	if count > 0 && interval >= (deadlineNs+count-1)/count {
		return errors.New("planned offering span cannot fit the complete configured timeout")
	}
	return nil
}
