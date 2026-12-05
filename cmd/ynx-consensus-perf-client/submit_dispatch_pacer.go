package main

import (
	"context"
	"errors"
	"math"
	"math/big"
	"time"
)

// dispatchInterval uses the exact value of the configured float64 rate, then
// rounds the interval up to whole nanoseconds, so recorded eligibility
// timestamps are not spaced more closely by rounding down the interval.
func dispatchInterval(rate float64) (time.Duration, error) {
	if math.IsNaN(rate) || math.IsInf(rate, 0) || rate <= 0 || rate > 2048 {
		return 0, errors.New("dispatch rate must be finite and in (0, 2048]")
	}
	r := new(big.Rat).SetFloat64(rate)
	numerator := new(big.Int).Mul(big.NewInt(int64(time.Second)), r.Denom())
	quotient, remainder := new(big.Int), new(big.Int)
	quotient.QuoRem(numerator, r.Num(), remainder)
	if remainder.Sign() != 0 {
		quotient.Add(quotient, big.NewInt(1))
	}
	if quotient.Sign() <= 0 || !quotient.IsInt64() {
		return 0, errors.New("dispatch interval is outside the representable range")
	}
	return time.Duration(quotient.Int64()), nil
}

// submitDispatchPacer spaces the eligibility timestamps recorded in its
// serialized section. It cannot control when a caller receives a return,
// subsequently runs, or sends bytes. A delayed caller does not accumulate
// eligibility events for later catch-up.
type submitDispatchPacer struct {
	interval time.Duration
	gate     chan struct{}
	last     time.Time   // Accessed only while holding gate.
	timer    *time.Timer // Retained only after consuming its tick; gate protected.
}

func newSubmitDispatchPacer(interval time.Duration) (*submitDispatchPacer, error) {
	if interval <= 0 {
		return nil, errors.New("dispatch interval must be positive")
	}
	p := &submitDispatchPacer{interval: interval, gate: make(chan struct{}, 1)}
	p.gate <- struct{}{}
	return p, nil
}

// acquire returns a monotonic eligibility timestamp, or false if cancellation
// or an elapsed deadline is observed before that sample. Cancellation can race
// with the final check; the caller must also check its own submission context.
func (p *submitDispatchPacer) acquire(ctx context.Context) (time.Time, bool) {
	select {
	case <-ctx.Done():
		return time.Time{}, false
	case <-p.gate:
	}
	defer func() { p.gate <- struct{}{} }()
	if _, ok := dispatchContextTime(ctx); !ok {
		p.discardTimer()
		return time.Time{}, false
	}
	if !p.last.IsZero() {
		if remaining := time.Until(p.last.Add(p.interval)); remaining > 0 {
			timer := p.timer
			p.timer = nil
			if timer == nil {
				timer = time.NewTimer(remaining)
			} else {
				timer.Reset(remaining)
			}
			select {
			case <-ctx.Done():
				timer.Stop()
				return time.Time{}, false
			case <-timer.C:
				p.timer = timer
			}
		}
	}
	now, ok := dispatchContextTime(ctx)
	if !ok {
		p.discardTimer()
		return time.Time{}, false
	}
	p.last = now
	return now, true
}

// discardTimer is only called while holding gate. A waiter canceled before it
// acquires gate has not touched the timer owned by the active caller.
func (p *submitDispatchPacer) discardTimer() {
	if p.timer != nil {
		p.timer.Stop()
		p.timer = nil
	}
}

func dispatchContextTime(ctx context.Context) (time.Time, bool) {
	deadline, ok := ctx.Deadline()
	if ctx.Err() != nil {
		return time.Time{}, false
	}
	now := time.Now()
	if !dispatchBeforeDeadline(now, deadline, ok) {
		return time.Time{}, false
	}
	return now, true
}

func dispatchBeforeDeadline(now, deadline time.Time, hasDeadline bool) bool {
	return !hasDeadline || now.Before(deadline)
}
