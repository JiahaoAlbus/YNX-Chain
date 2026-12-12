//go:build (linux || darwin) && cgo && cloud_link_finite_get && securelink_openssl && securelink_reviewed_server_tls

package main

import (
	"context"
	"errors"
	"net/http"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/authservertls"
)

func TestIDERuntimeLINKUnqualifiedSourceRetainsFirstCause(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	owner := &ideRuntimeOwner{}
	err := retainOriginalIDEListener(ctx, owner, &ideDeploymentStartupInputs{})
	if !errors.Is(err, authservertls.ErrSourceNotSupplied) || owner.listener == nil {
		t.Fatalf("expected original unqualified Source and retained partial: %v", err)
	}
	listener := owner.listener
	if listener.FirstCause() != err || listener.Current(ctx) == nil {
		t.Fatal("unqualified listener became current or lost its first cause")
	}
	if _, err := listener.Identity(ctx); err == nil {
		t.Fatal("unqualified listener supplied identity")
	}
	if err := serveOriginalIDEHTTP(&http.Server{}, owner); err == nil {
		t.Fatal("unqualified listener admitted the normal Cloud HTTP entry")
	}
	listener.Retire()
	for attempt := 0; attempt < 2; attempt++ {
		closed, closeErr := closeOriginalIDEListener(owner)
		state := listener.Lifetime()
		if !closed || !errors.Is(closeErr, authservertls.ErrSourceNotSupplied) ||
			!state.PhysicalComplete || state.BorrowHeld || state.Connections != 0 ||
			state.IssuerCalls != 0 || listener.FirstCause() != err {
			t.Fatalf("close %d lost original refusal or physical cleanup: %v, %+v", attempt, closeErr, state)
		}
	}
}
