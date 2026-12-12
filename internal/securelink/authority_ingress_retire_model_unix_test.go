//go:build linux || darwin

package securelink

import (
	"errors"
	"net/http"
	"testing"
	"time"
)

type blockedRetirementFlush struct {
	header           http.Header
	entered, release chan struct{}
	err              error
}

func (w *blockedRetirementFlush) Header() http.Header       { return w.header }
func (*blockedRetirementFlush) WriteHeader(int)             {}
func (*blockedRetirementFlush) Write(p []byte) (int, error) { return len(p), nil }
func (w *blockedRetirementFlush) FlushError() error         { close(w.entered); <-w.release; return w.err }

// This deliberately blocked writer is a controlled callback, not a real TLS
// or network retirement. It checks the shared waiting boundary and first cause.
func TestAuthorityRetireBlockedFlushAndSelectedControlModel(t *testing.T) {
	i, s := newAuthorityDispatchFixture()
	i.mu.Lock()
	s.backendPossible = true
	i.mu.Unlock()
	selected, releaseControl := make(chan struct{}), make(chan struct{})
	controlDone := make(chan error, 1)
	go func() {
		controlDone <- modelAuthorityDispatch(s, authorityDispatchControl, func() error { close(selected); <-releaseControl; return nil })
	}()
	<-selected
	retired := make(chan error, 1)
	go func() { retired <- i.Retire() }()
	deadline := time.Now().Add(time.Second)
	for {
		i.mu.Lock()
		chosen := s.retireRefusal != nil
		i.mu.Unlock()
		if chosen {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("refusal not selected")
		}
		time.Sleep(time.Millisecond)
	}
	late := errors.New("PUBLIC blocked flush failure")
	w := &blockedRetirementFlush{header: make(http.Header), entered: make(chan struct{}), release: make(chan struct{}), err: late}
	writerDone := make(chan struct{})
	go func() { defer close(writerDone); s.backendFailure(w, "invalid authority response", nil) }()
	select {
	case <-w.entered:
	case <-time.After(time.Second):
		t.Fatal("controlled flush did not start")
	}
	select {
	case err := <-retired:
		if !errors.Is(err, errAuthorityControlPairUnknown) {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("shared refusal wait did not expire")
	}
	i.mu.Lock()
	first, inFlight := i.pairFirst, s.dispatchByKind[authorityDispatchControl]
	i.mu.Unlock()
	if !errors.Is(first, errAuthorityControlPairUnknown) || inFlight != 1 {
		t.Fatalf("lost UNKNOWN/in-flight: %v %d", first, inFlight)
	}
	close(w.release)
	<-writerDone
	close(releaseControl)
	if err := <-controlDone; err != nil {
		t.Fatal(err)
	}
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.pairFirst != first || len(s.dispatchSecondary) == 0 || !errors.Is(s.dispatchSecondary[len(s.dispatchSecondary)-1], late) {
		t.Fatalf("first/late mismatch: %v %#v", i.pairFirst, s.dispatchSecondary)
	}
}
