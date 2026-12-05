package main

import (
	"context"
	"errors"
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

type fixedDispatchPlanDeadline struct {
	context.Context
	deadline time.Time
}

func (c fixedDispatchPlanDeadline) Deadline() (time.Time, bool) { return c.deadline, true }

func TestRemainingDispatchPlanRejectsMissingCanceledAndShortWindows(t *testing.T) {
	if err := validateRemainingDispatchPlan(nil, time.Second, 1, 1, 2048); err == nil {
		t.Fatal("missing context was accepted")
	}
	if err := validateRemainingDispatchPlan(context.Background(), time.Second, 1, 1, 2048); err == nil {
		t.Fatal("context without a deadline was accepted")
	}
	canceled, cancel := context.WithCancel(context.Background())
	cancel()
	if err := validateRemainingDispatchPlan(canceled, time.Second, 1, 1, 2048); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancellation was not preserved: %v", err)
	}
	past := fixedDispatchPlanDeadline{Context: context.Background(), deadline: time.Now().Add(-time.Second)}
	if err := validateRemainingDispatchPlan(past, time.Second, 1, 1, 2048); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("elapsed deadline without notification was accepted: %v", err)
	}
	short := fixedDispatchPlanDeadline{Context: context.Background(), deadline: time.Now().Add(100 * time.Millisecond)}
	if err := validateDispatchPlan(100*time.Millisecond, 2, 1, 2048, 30*time.Second); err != nil {
		t.Fatalf("original full-timeout check unexpectedly rejected the example: %v", err)
	}
	if err := validateRemainingDispatchPlan(short, 100*time.Millisecond, 2, 1, 2048); err == nil {
		t.Fatal("plan that cannot fit the remaining deadline was accepted")
	}
	future := fixedDispatchPlanDeadline{Context: context.Background(), deadline: time.Now().Add(5 * time.Second)}
	if err := validateRemainingDispatchPlan(future, 100*time.Millisecond, 2, 2, 2048); err != nil {
		t.Fatalf("plan with enough remaining time was rejected: %v", err)
	}
}

type blockedDispatchDeadline struct {
	context.Context
	deadline time.Time
	entered  chan struct{}
	release  chan struct{}
}

func (c blockedDispatchDeadline) Deadline() (time.Time, bool) {
	close(c.entered)
	<-c.release
	return c.deadline, true
}

func TestRemainingDispatchPlanChecksTimeAfterDeadlineRead(t *testing.T) {
	deadline := time.Now().Add(30 * time.Millisecond)
	blocked := blockedDispatchDeadline{Context: context.Background(), deadline: deadline, entered: make(chan struct{}), release: make(chan struct{})}
	done := make(chan error, 1)
	go func() { done <- validateRemainingDispatchPlan(blocked, time.Second, 1, 1, 2048) }()
	select {
	case <-blocked.entered:
	case <-time.After(time.Second):
		close(blocked.release)
		t.Fatal("deadline read did not reach barrier")
	}
	if wait := time.Until(deadline); wait > 0 {
		time.Sleep(wait)
	}
	close(blocked.release)
	select {
	case err := <-done:
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("deadline crossed during read was not rejected: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("remaining-time check did not retire")
	}
}

func TestRemainingDispatchPlanChecksCancellationAfterDeadlineRead(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	blocked := blockedDispatchDeadline{Context: ctx, deadline: time.Now().Add(time.Minute), entered: make(chan struct{}), release: make(chan struct{})}
	done := make(chan error, 1)
	go func() { done <- validateRemainingDispatchPlan(blocked, time.Second, 1, 1, 2048) }()
	select {
	case <-blocked.entered:
	case <-time.After(time.Second):
		close(blocked.release)
		t.Fatal("deadline read did not reach barrier")
	}
	cancel()
	close(blocked.release)
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("cancellation during deadline read was not preserved: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("canceled remaining-time check did not retire")
	}
}

type blockedDispatchError struct {
	context.Context
	deadline time.Time
	entered  chan struct{}
	release  chan struct{}
}

func (c blockedDispatchError) Deadline() (time.Time, bool) { return c.deadline, true }
func (c blockedDispatchError) Err() error {
	close(c.entered)
	<-c.release
	return nil
}

func TestRemainingDispatchPlanChecksTimeAfterErrorRead(t *testing.T) {
	deadline := time.Now().Add(30 * time.Millisecond)
	blocked := blockedDispatchError{Context: context.Background(), deadline: deadline, entered: make(chan struct{}), release: make(chan struct{})}
	done := make(chan error, 1)
	go func() { done <- validateRemainingDispatchPlan(blocked, time.Second, 1, 1, 2048) }()
	select {
	case <-blocked.entered:
	case <-time.After(time.Second):
		close(blocked.release)
		t.Fatal("error read did not reach barrier")
	}
	if wait := time.Until(deadline); wait > 0 {
		time.Sleep(wait)
	}
	close(blocked.release)
	select {
	case err := <-done:
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("deadline crossed during error read was not rejected: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("remaining-time check did not retire")
	}
}
