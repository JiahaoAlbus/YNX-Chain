//go:build linux || darwin

package securelink

import (
	"net/http"
	"testing"
	"time"
)

type authorityDeadlineWriter struct {
	header http.Header
	writes int
}

func (w *authorityDeadlineWriter) Header() http.Header         { return w.header }
func (w *authorityDeadlineWriter) WriteHeader(int)             { w.writes++ }
func (w *authorityDeadlineWriter) Write(p []byte) (int, error) { w.writes++; return len(p), nil }

// State model of the scheduler gap after the shared monotonic deadline and
// before the waiting Retire goroutine records expiration; no real timer claim.
func TestAuthorityRetireDoesNotSelectRefusalAfterDeadlineModel(t *testing.T) {
	i, s := newAuthorityDispatchFixture()
	i.mu.Lock()
	i.retired = true
	i.retireDeadline = time.Now().Add(-time.Millisecond)
	s.retireRefusal = make(chan struct{})
	s.backendPossible = true
	i.mu.Unlock()
	w := &authorityDeadlineWriter{header: make(http.Header)}
	var caught any
	func() { defer func() { caught = recover() }(); s.backendFailure(w, "invalid authority response", nil) }()
	if caught != http.ErrAbortHandler || w.writes != 0 {
		t.Fatalf("post-deadline refusal selected: panic=%v writes=%d", caught, w.writes)
	}
}
