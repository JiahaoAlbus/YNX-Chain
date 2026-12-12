//go:build linux || darwin

package securelink

import (
	"context"
	"errors"
	"io"
	"os"
	"runtime"
	"sync/atomic"
	"testing"
	"time"
)

type authorityTransferredFault struct {
	original         io.Closer
	mode             string
	cause            error
	calls            atomic.Int32
	entered, release chan struct{}
}

func (f *authorityTransferredFault) Close() error {
	f.calls.Add(1)
	switch f.mode {
	case "panic":
		panic(f.cause)
	case "goexit":
		runtime.Goexit()
	case "blocked":
		close(f.entered)
		<-f.release
	}
	if err := f.original.Close(); err != nil {
		return err
	}
	if f.mode == "error" {
		return f.cause
	}
	return nil
}

func TestAuthorityTransferredCloseOriginalWitness(t *testing.T) {
	for _, kind := range []string{"unix", "file"} {
		for _, mode := range []string{"success", "error", "panic", "goexit", "blocked"} {
			t.Run(kind+"/"+mode, func(t *testing.T) {
				var original io.Closer
				if kind == "unix" {
					path, ops := newAuthorityDialFixture(t)
					conn, err := ops.dial(context.Background(), path)
					if err != nil {
						t.Fatal(err)
					}
					original = conn
				} else {
					file, err := os.CreateTemp(t.TempDir(), "original-")
					if err != nil {
						t.Fatal(err)
					}
					original = file
				}
				first := errors.New("PUBLIC transferred close error")
				fault := &authorityTransferredFault{original: original, mode: mode, cause: first, entered: make(chan struct{}), release: make(chan struct{})}
				owner, err := newAuthorityTransferredClose(fault)
				if err != nil {
					t.Fatal(err)
				}
				ended := make(chan struct{})
				result := make(chan error, 1)
				go func() { defer close(ended); result <- owner.close() }()
				if mode == "blocked" {
					select {
					case <-fault.entered:
					case <-time.After(time.Second):
						t.Fatal("close not entered")
					}
					if err := owner.close(); !errors.Is(err, errAuthorityTransferredClosePending) {
						t.Fatalf("concurrent close: %v", err)
					}
					select {
					case <-owner.closeDone():
						t.Fatal("premature done")
					default:
					}
					close(fault.release)
				}
				select {
				case <-ended:
				case <-time.After(time.Second):
					t.Fatal("close did not terminate")
				}
				var closeErr error
				select {
				case closeErr = <-result:
				default:
				}
				status := owner.status()
				if fault.calls.Load() != 1 || !status.Started {
					t.Fatalf("original close: calls=%d %+v", fault.calls.Load(), status)
				}
				switch mode {
				case "success", "blocked":
					if closeErr != nil || !status.Confirmed || owner.close() != nil {
						t.Fatalf("successful close: %v %+v", closeErr, status)
					}
				case "error":
					if !status.Returned || status.Confirmed || !errors.Is(closeErr, first) || !errors.Is(owner.close(), errAuthorityControlPairUnknown) {
						t.Fatalf("error witness: %v %+v", closeErr, status)
					}
				case "panic":
					if status.Returned || status.Confirmed || !errors.Is(closeErr, first) || !errors.Is(owner.close(), first) {
						t.Fatalf("panic witness: %v %+v", closeErr, status)
					}
				case "goexit":
					if status.Returned || status.Confirmed || !errors.Is(owner.close(), errAuthorityControlPairUnknown) {
						t.Fatalf("goexit witness: %+v", status)
					}
				}
				if fault.calls.Load() != 1 {
					t.Fatalf("retried original close %d", fault.calls.Load())
				}
				authorityTransferredCloseCustody.Lock()
				_, held := authorityTransferredCloseCustody.live[owner]
				authorityTransferredCloseCustody.Unlock()
				if held != (mode == "error" || mode == "panic" || mode == "goexit") {
					t.Fatalf("custody=%v", held)
				}
			})
		}
	}
}
