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
	if ctx.Err() != nil {
		w.close()
		return false
	}
	remaining := time.Until(target)
	if remaining <= 0 {
		if ctx.Err() != nil {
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
		if ctx.Err() != nil {
			w.close()
			return false
		}
		return true
	}
}
