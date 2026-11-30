package main

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type pacedWaitNotifyContext struct {
	context.Context
	once    sync.Once
	checks  atomic.Int32
	waiting chan struct{}
}

type pacedWaitCheckContext struct {
	context.Context
	checks atomic.Int32
	cancel context.CancelFunc
}

func (c *pacedWaitCheckContext) Err() error {
	if c.checks.Add(1) == 2 && c.cancel != nil {
		c.cancel()
	}
	return c.Context.Err()
}

func (c *pacedWaitNotifyContext) Done() <-chan struct{} {
	c.once.Do(func() { close(c.waiting) })
	return c.Context.Done()
}

func (c *pacedWaitNotifyContext) Err() error {
	c.checks.Add(1)
	return c.Context.Err()
}

func TestPacedOfferWaiterReusesTimerAndDoesNotWakeEarly(t *testing.T) {
	var w pacedOfferWaiter
	defer w.close()
	if !w.wait(context.Background(), time.Now().Add(-time.Second)) || w.timer != nil {
		t.Fatal("already-due target should not allocate a timer")
	}
	var first *time.Timer
	for i := 0; i < 3; i++ {
		target := time.Now().Add(100 * time.Millisecond)
		ctx := &pacedWaitNotifyContext{Context: context.Background(), waiting: make(chan struct{})}
		if !w.wait(ctx, target) || time.Now().Before(target) || ctx.checks.Load() != 2 {
			t.Fatal("future target failed or woke early")
		}
		select {
		case <-ctx.waiting:
		default:
			t.Fatal("future target was not observed in the timer select")
		}
		if i == 0 {
			first = w.timer
			if first == nil {
				t.Fatal("initial future target did not create a timer")
			}
		} else if w.timer != first {
			t.Fatal("offer loop replaced its timer")
		}
	}
}

func TestPacedOfferWaiterContextCheckOrder(t *testing.T) {
	var due pacedOfferWaiter
	dueCtx := &pacedWaitCheckContext{Context: context.Background()}
	if !due.wait(dueCtx, time.Now().Add(-time.Second)) || dueCtx.checks.Load() != 2 {
		t.Fatal("due path must check cancellation before and after the target check")
	}
	due.close()

	base, cancel := context.WithCancel(context.Background())
	defer cancel()
	ctx := &pacedWaitCheckContext{Context: base, cancel: cancel}
	var future pacedOfferWaiter
	if future.wait(ctx, time.Now().Add(100*time.Millisecond)) || !future.closed || future.timer == nil || ctx.checks.Load() != 2 {
		t.Fatal("timer wake must recheck cancellation before accepting work")
	}
}

func TestPacedOfferWaiterCancellationRetiresTimer(t *testing.T) {
	pre, cancelPre := context.WithCancel(context.Background())
	cancelPre()
	preCheck := &pacedWaitCheckContext{Context: pre}
	var alreadyCancelled pacedOfferWaiter
	if alreadyCancelled.wait(preCheck, time.Now().Add(time.Hour)) || !alreadyCancelled.closed || alreadyCancelled.timer != nil || preCheck.checks.Load() != 1 {
		t.Fatal("pre-cancelled wait allocated or accepted work")
	}

	base, cancel := context.WithCancel(context.Background())
	ctx := &pacedWaitNotifyContext{Context: base, waiting: make(chan struct{})}
	var w pacedOfferWaiter
	result := make(chan bool, 1)
	retired := false
	defer func() {
		cancel()
		if !retired {
			select {
			case <-result:
			case <-time.After(time.Second):
				t.Error("timer wait retirement is unknown after cancellation")
			}
		}
	}()
	go func() { result <- w.wait(ctx, time.Now().Add(time.Hour)) }()
	select {
	case <-ctx.waiting:
	case <-time.After(time.Second):
		t.Fatal("future wait did not reach its timer select")
	}
	cancel()
	select {
	case ok := <-result:
		retired = true
		if ok || !w.closed || w.timer == nil || ctx.checks.Load() != 1 {
			t.Fatal("cancelled timer did not retire")
		}
	case <-time.After(time.Second):
		t.Fatal("cancelled timer failed to return")
	}
	if w.wait(context.Background(), time.Now().Add(-time.Second)) {
		t.Fatal("retired timer was reused")
	}
	w.close()
}
