package main

import (
	"errors"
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
