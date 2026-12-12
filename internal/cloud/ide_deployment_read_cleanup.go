package cloud

import (
	"context"
	"net/http"
	"reflect"
	"sync"
)

// Cleanup only. The concrete original Auth adapter supplies this port; it
// cannot authenticate, consume a nonce, reopen a Source or stop a deployment.
type originalIDEReadRequestReleaser interface {
	ReleaseOriginalFiniteGETRequest(context.Context, *http.Request) (bool, error)
}

// Only the concrete normal Auth adapter can bind the cleanup owner to the
// same original catalog used by the handler's principal admission.
type originalIDEReadCleanupBinding interface {
	originalIDEReadRequestReleaser
	originalIDEReadCleanupMatches(IDEDeploymentAuthority) bool
}

// A selected original Auth child, retained only for the same request. This
// port cannot create authority or prove that a foreign transport has closed.
type originalIDEReadConsumerHold interface {
	Retire()
	Close() (bool, error)
}

type originalIDEReadRequestDebt struct {
	mu                sync.Mutex
	owner             originalIDEReadRequestReleaser
	request           *http.Request
	ctx               context.Context
	closed            bool
	first             error
	retired           bool
	consumerSelected  bool
	consumerBorrowing bool
	consumerDelivered bool
	consumer          originalIDEReadConsumerHold
}

// Caller holds d.mu. Selection remains consumed even if no hold is returned:
// a failed or uncertain opening is not permission to enter it again.
func (d *originalIDEReadRequestDebt) beginConsumerLocked() bool {
	if d.retired || d.closed || d.consumerSelected || d.consumerBorrowing {
		return false
	}
	d.consumerSelected = true
	d.consumerBorrowing = true
	return true
}

// The borrow and its operation-scope checks occur outside d.mu. Adopt a real
// nonnil partial before examining status or concurrent handler retirement.
// No foreign transfer can have started before a hold is returned to its owner.
func (d *originalIDEReadRequestDebt) finishConsumer(hold originalIDEReadConsumerHold, openErr error) (bool, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if !d.consumerBorrowing {
		return false, ErrDenied
	}
	d.consumerBorrowing = false
	if hold != nil {
		d.consumer = hold
	}
	if openErr == nil && hold == nil {
		openErr = ErrDenied
	}
	if openErr == nil && d.ctx.Err() != nil {
		openErr = d.ctx.Err()
	}
	if openErr == nil && d.retired {
		openErr = ErrDenied
	}
	if openErr != nil {
		if d.first == nil {
			d.first = openErr
		}
		if hold != nil {
			hold.Retire()
			closed, closeErr := hold.Close() // local only; no transport entered
			if d.first == nil {
				d.first = closeErr
			}
			if closed {
				d.consumer = nil
			}
		}
		return false, openErr
	}
	// This lock-protected transition is the ownership handoff. From this point
	// the recipient must adopt the same hold even if the handler retires before
	// the function returns; a failed live check grants no permission to send.
	d.consumerDelivered = true
	return true, nil
}

func (d *originalIDEReadRequestDebt) release() (bool, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.retired = true
	if d.consumerBorrowing {
		return false, d.first // selection is still owned; never drop its partial
	}
	if d.consumer != nil {
		d.consumer.Retire()
		if !d.consumerDelivered {
			closed, err := d.consumer.Close() // never handed to a transport
			if d.first == nil {
				d.first = err
			}
			if !closed {
				return false, d.first
			}
			d.consumer = nil
		}
		// A delivered hold is closed only by its original transport owner
		// after its independent close witness. Auth keeps the child active.
	}
	if !d.closed {
		closed, err := d.owner.ReleaseOriginalFiniteGETRequest(d.ctx, d.request)
		if d.first == nil {
			d.first = err
		}
		d.closed = closed
	}
	return d.closed, d.first
}

type originalIDEReadRequestDebts struct {
	mu      sync.Mutex
	pending map[*http.Request]*originalIDEReadRequestDebt
	first   error
}

func (d *ideDeploymentService) captureOriginalIDEReadDebt(r *http.Request) bool {
	if !requiresOriginalIDEReadCleanup(r) {
		d.readRequestDebts.capture(r, d.v2Authority)
		return true
	}
	owner := d.finiteReadOwner
	if owner == nil || !owner.originalIDEReadCleanupMatches(d.authority) {
		return false
	}
	d.readRequestDebts.capture(r, owner)
	d.readRequestDebts.mu.Lock()
	debt := d.readRequestDebts.pending[r]
	d.readRequestDebts.mu.Unlock()
	if debt == nil || r == nil {
		return false
	}
	debt.mu.Lock()
	defer debt.mu.Unlock()
	// A previously captured request must never be rebound to a new owner or
	// context. Value.Comparable also checks dynamic interface members.
	return !debt.retired && !debt.closed && debt.request == r &&
		reflect.ValueOf(debt.ctx).Comparable() && reflect.ValueOf(r.Context()).Comparable() && debt.ctx == r.Context() &&
		reflect.ValueOf(debt.owner).Comparable() && reflect.ValueOf(owner).Comparable() && debt.owner == owner
}

func (s *originalIDEReadRequestDebts) capture(r *http.Request, authority any) {
	owner, ok := authority.(originalIDEReadRequestReleaser)
	if !ok || r == nil || r.Method != http.MethodGet {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.pending == nil {
		s.pending = make(map[*http.Request]*originalIDEReadRequestDebt)
	}
	if s.pending[r] == nil {
		s.pending[r] = &originalIDEReadRequestDebt{owner: owner, request: r, ctx: r.Context()}
	}
}

func (s *originalIDEReadRequestDebts) release(r *http.Request) {
	s.mu.Lock()
	d := s.pending[r]
	s.mu.Unlock()
	if d == nil {
		return
	}
	closed, err := d.release() // no Auth call while inventory mutex is held
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.first == nil {
		s.first = err
	}
	if closed && s.pending[r] == d {
		delete(s.pending, r)
	}
}

func (s *originalIDEReadRequestDebts) drain() (bool, error) {
	s.mu.Lock()
	requests := make([]*http.Request, 0, len(s.pending))
	for r := range s.pending {
		requests = append(requests, r)
	}
	s.mu.Unlock()
	for _, r := range requests {
		s.release(r)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.pending) == 0, s.first
}
