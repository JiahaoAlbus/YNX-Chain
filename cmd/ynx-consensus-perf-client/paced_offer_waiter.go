package main

import (
	"context"
	"time"
)

// pacedOfferWaiter belongs to one offer loop. A timer is reset only after that
// loop has received its previous tick; cancellation permanently retires it.
type pacedOfferWaiter struct {
	timer  *time.Timer
	closed bool
}

func (w *pacedOfferWaiter) close() {
	if w.closed {
		return
	}
	w.closed = true
	if w.timer != nil {
		w.timer.Stop()
	}
}

func (w *pacedOfferWaiter) wait(ctx context.Context, target time.Time) bool {
	if w.closed {
		return false
	}
	if !pacedOfferContextOpen(ctx) {
		w.close()
		return false
	}
	remaining := time.Until(target)
	if remaining <= 0 {
		if !pacedOfferContextOpen(ctx) {
			w.close()
			return false
		}
		return true
	}
	if w.timer == nil {
		w.timer = time.NewTimer(remaining)
	} else {
		w.timer.Reset(remaining)
	}
	select {
	case <-ctx.Done():
		w.close()
		return false
	case <-w.timer.C:
		if !pacedOfferContextOpen(ctx) {
			w.close()
			return false
		}
		return true
	}
}

// A deadline can be elapsed before cancellation notification is observed.
// Sampling after Deadline and Err avoids using a stale time if either call is
// delayed; cancellation or preemption after this check can still race.
func pacedOfferContextOpen(ctx context.Context) bool {
	deadline, hasDeadline := ctx.Deadline()
	if ctx.Err() != nil {
		return false
	}
	return !hasDeadline || time.Now().Before(deadline)
}
