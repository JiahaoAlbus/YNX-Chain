//go:build linux || darwin

package securelink

import (
	"context"
	"errors"
	"runtime"
	"sync/atomic"
	"testing"
	"time"
)

func newAuthorityDispatchFixture() (*AuthorityIPCIngress, *authorityIngressRequest) {
	i := &AuthorityIPCIngress{active: make(map[*authorityIngressRequest]bool), drained: make(chan struct{}), changed: make(chan struct{})}
	s := &authorityIngressRequest{ingress: i, ctx: context.Background(), cancel: func() {}}
	s.active.Store(true)
	i.active[s] = true
	return i, s
}

// Model only the already-authorized ingress-lock transition. This helper is
// test-only and is not a Gate or a production authority substitute.
func modelAuthorityDispatch(s *authorityIngressRequest, kind authorityDispatchKind, fn func() error) (err error) {
	i := s.ingress
	i.mu.Lock()
	err = s.beginDispatchLocked(kind)
	i.mu.Unlock()
	if err != nil {
		return err
	}
	returned := false
	defer func() {
		value := recover()
		cause := err
		if original, ok := value.(error); ok {
			cause = original
		}
		i.mu.Lock()
		s.finishDispatchLocked(kind, returned, cause)
		i.mu.Unlock()
		if value != nil {
			panic(value)
		}
	}()
	err = fn()
	returned = true
	return err
}

func TestAuthorityDispatchFenceRealUnixInFlight(t *testing.T) {
	path, ops := newAuthorityDialFixture(t)
	conn, err := ops.dial(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	i, s := newAuthorityDispatchFixture()
	selected, release := make(chan struct{}), make(chan struct{})
	result := make(chan error, 1)
	go func() {
		result <- modelAuthorityDispatch(s, authorityDispatchControl, func() error {
			close(selected)
			<-release
			_, err := conn.Write([]byte("PUBLIC original selected frame"))
			return err
		})
	}()
	select {
	case <-selected:
	case <-time.After(time.Second):
		t.Fatal("original frame not selected")
	}
	if err := i.Retire(); !errors.Is(err, errAuthorityControlPairUnknown) {
		t.Fatal(err)
	}
	var later atomic.Int32
	if err := modelAuthorityDispatch(s, authorityDispatchControl, func() error { later.Add(1); return nil }); !errors.Is(err, ErrDenied) || later.Load() != 0 {
		t.Fatalf("new post-retire selection: %v calls=%d", err, later.Load())
	}
	i.mu.Lock()
	first, inFlight := i.pairFirst, s.dispatchInFlight
	i.mu.Unlock()
	if !s.pairUnknown.Load() || !errors.Is(first, errAuthorityControlPairUnknown) || inFlight != 1 {
		t.Fatalf("in-flight witness: %v count=%d", first, inFlight)
	}
	close(release)
	select {
	case err := <-result:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("original selected write did not return")
	}
	if !s.pairUnknown.Load() {
		t.Fatal("completion erased crossing unknown")
	}
}

func TestAuthorityDispatchErrorAndGoexitRetainFirst(t *testing.T) {
	for _, mode := range []string{"error", "goexit"} {
		t.Run(mode, func(t *testing.T) {
			i, s := newAuthorityDispatchFixture()
			first := errors.New("PUBLIC original dispatch error")
			done := make(chan struct{})
			go func() {
				defer close(done)
				_ = modelAuthorityDispatch(s, authorityDispatchControl, func() error {
					if mode == "goexit" {
						runtime.Goexit()
					}
					return first
				})
			}()
			select {
			case <-done:
			case <-time.After(time.Second):
				t.Fatal("dispatch did not terminate")
			}
			i.mu.Lock()
			got, inFlight := i.pairFirst, s.dispatchInFlight
			i.mu.Unlock()
			if !s.pairUnknown.Load() || !errors.Is(got, errAuthorityControlPairUnknown) || inFlight != 0 || (mode == "error" && !errors.Is(got, first)) {
				t.Fatalf("first dispatch failure: %v count=%d", got, inFlight)
			}
			if err := i.Retire(); !errors.Is(err, errAuthorityControlPairUnknown) {
				t.Fatal(err)
			}
			i.mu.Lock()
			after := i.pairFirst
			i.mu.Unlock()
			if after != got {
				t.Fatalf("retire replaced first: %v -> %v", got, after)
			}
		})
	}
}
