package cloud

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"testing"
)

// PUBLIC lifecycle controls only: no proof, Source, transport or receiver.
type publicIDEConsumerHold struct {
	mu         sync.Mutex
	retired    bool
	closed     bool
	closeReady bool
	closeCalls int
}

func (h *publicIDEConsumerHold) Retire() {
	h.mu.Lock()
	h.retired = true
	h.mu.Unlock()
}

func (h *publicIDEConsumerHold) Close() (bool, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.closeCalls++
	if !h.closeReady {
		return false, nil
	}
	h.closed = true
	return true, nil
}

func (h *publicIDEConsumerHold) state() (bool, bool, int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.retired, h.closed, h.closeCalls
}

func TestIDEReadConsumerSelectionRetainsLatePartial(t *testing.T) {
	r, _ := http.NewRequest(http.MethodGet, "https://public.invalid/", nil)
	hold := &publicIDEConsumerHold{closeReady: true}
	ownerCalls := 0
	a := &publicIDEReadRelease{call: func(context.Context, *http.Request) (bool, error) {
		ownerCalls++
		return true, nil
	}}
	var debts originalIDEReadRequestDebts
	debts.capture(r, a)
	debt := debts.pending[r]
	entered, resume := make(chan bool, 1), make(chan struct{})
	type openingResult struct {
		delivered bool
		err       error
	}
	result := make(chan openingResult, 1)
	go func() {
		debt.mu.Lock()
		selected := debt.beginConsumerLocked()
		debt.mu.Unlock()
		entered <- selected
		if !selected {
			return
		}
		<-resume // model a real original fence/borrow still in flight
		delivered, err := debt.finishConsumer(hold, nil)
		result <- openingResult{delivered: delivered, err: err}
	}()
	if !<-entered {
		t.Fatal("original selection refused")
	}
	debt.mu.Lock()
	duplicate := debt.beginConsumerLocked()
	debt.mu.Unlock()
	if duplicate {
		close(resume)
		t.Fatal("concurrent or duplicate selection was accepted")
	}

	// Handler retirement must not release or forget an opening still in flight.
	debts.release(r)
	if ownerCalls != 0 || len(debts.pending) != 1 {
		t.Fatal("parent released while the original borrow was in flight")
	}
	close(resume)
	finished := <-result
	if finished.delivered || !errors.Is(finished.err, ErrDenied) {
		t.Fatal("late hold was delivered after handler retirement", finished.delivered, finished.err)
	}
	retired, closed, closes := hold.state()
	if !retired || !closed || closes != 1 {
		t.Fatal("untransferred late hold was not locally drained")
	}
	if done, first := debts.drain(); !done || !errors.Is(first, ErrDenied) || ownerCalls != 1 {
		t.Fatal("original parent did not drain with its first cause", done, first, ownerCalls)
	}
	debt.mu.Lock()
	again := debt.beginConsumerLocked()
	debt.mu.Unlock()
	if again {
		t.Fatal("a retired selection was reopened")
	}
}

func TestIDEReadConsumerTransferredHoldRequiresOriginalClose(t *testing.T) {
	r, _ := http.NewRequest(http.MethodGet, "https://public.invalid/", nil)
	hold := &publicIDEConsumerHold{closeReady: true}
	first := errors.New("PUBLIC physical close not yet witnessed")
	ownerCalls := 0
	a := &publicIDEReadRelease{call: func(context.Context, *http.Request) (bool, error) {
		ownerCalls++
		_, closed, _ := hold.state()
		if !closed {
			return false, first
		}
		return true, nil
	}}
	var debts originalIDEReadRequestDebts
	debts.capture(r, a)
	debt := debts.pending[r]
	debt.mu.Lock()
	selected := debt.beginConsumerLocked()
	debt.mu.Unlock()
	if !selected {
		t.Fatal("original selection refused")
	}
	if delivered, err := debt.finishConsumer(hold, nil); !delivered || err != nil {
		t.Fatal("original hold not handed to its owner", delivered, err)
	}
	debts.release(r)
	retired, closed, closes := hold.state()
	if !retired || closed || closes != 0 || len(debts.pending) != 1 {
		t.Fatal("delivered hold was closed or forgotten without transport evidence")
	}
	if done, err := debts.drain(); done || !errors.Is(err, first) {
		t.Fatal("unknown transport was treated as complete", done, err)
	}
	// The PUBLIC fixture now models the original owner reporting physical close.
	if done, err := hold.Close(); !done || err != nil {
		t.Fatal("fixture close", done, err)
	}
	if done, err := debts.drain(); !done || !errors.Is(err, first) || ownerCalls < 2 {
		t.Fatal("original child did not drain or lost its first cause", done, err, ownerCalls)
	}
}

func TestIDEReadConsumerUntransferredPartialClosesLocally(t *testing.T) {
	r, _ := http.NewRequest(http.MethodGet, "https://public.invalid/", nil)
	hold := &publicIDEConsumerHold{}
	first := errors.New("PUBLIC original opening failed")
	a := &publicIDEReadRelease{call: func(context.Context, *http.Request) (bool, error) { return true, nil }}
	var debts originalIDEReadRequestDebts
	debts.capture(r, a)
	debt := debts.pending[r]
	debt.mu.Lock()
	selected := debt.beginConsumerLocked()
	debt.mu.Unlock()
	if !selected {
		t.Fatal("original selection refused")
	}
	if delivered, err := debt.finishConsumer(hold, first); delivered || !errors.Is(err, first) {
		t.Fatal("failed partial was delivered", delivered, err)
	}
	if done, err := debts.drain(); done || !errors.Is(err, first) {
		t.Fatal("pending local partial was lost", done, err)
	}
	hold.mu.Lock()
	hold.closeReady = true
	hold.mu.Unlock()
	if done, err := debts.drain(); !done || !errors.Is(err, first) {
		t.Fatal("local partial did not drain with its first cause", done, err)
	}
}
