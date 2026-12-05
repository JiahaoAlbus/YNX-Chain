package main

import (
	"context"
	"errors"
	"fmt"
	"time"
)

// validateDispatchPlan checks a necessary lower bound for one permit schedule
// shared across every round. Setup, execution and observation also use time;
// passing this check does not promise that a workload will complete.
func validateDispatchPlan(interval time.Duration, senders, rounds, maxRecords int, timeout time.Duration) error {
	if interval <= 0 || timeout <= 0 || senders <= 0 || rounds <= 0 || maxRecords <= 0 || senders > maxRecords/rounds {
		return errors.New("invalid bounded dispatch plan")
	}
	intervals := senders*rounds - 1
	if intervals > 0 && interval > (timeout-1)/time.Duration(intervals) {
		return errors.New("planned dispatch span cannot fit the complete configured timeout")
	}
	return nil
}

// validateRemainingDispatchPlan rechecks the same necessary bound against the
// caller's remaining deadline. Later setup, execution and observation can
// still prevent completion; a successful check is not a completion guarantee.
func validateRemainingDispatchPlan(ctx context.Context, interval time.Duration, senders, rounds, maxRecords int) error {
	if ctx == nil {
		return errors.New("dispatch plan context is missing")
	}
	deadline, hasDeadline := ctx.Deadline()
	if err := ctx.Err(); err != nil {
		return err
	}
	if !hasDeadline {
		return errors.New("dispatch plan deadline is missing")
	}
	// Read the current time after consulting the context: a delayed Deadline or
	// Err call must not extend the remaining window with an earlier timestamp.
	now := time.Now()
	if !now.Before(deadline) {
		return context.DeadlineExceeded
	}
	if err := validateDispatchPlan(interval, senders, rounds, maxRecords, deadline.Sub(now)); err != nil {
		return fmt.Errorf("remaining dispatch plan: %w", err)
	}
	return nil
}
