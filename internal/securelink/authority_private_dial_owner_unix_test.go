//go:build linux || darwin

package securelink

import (
	"context"
	"errors"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/securelink/native"
)

type authorityDialFault struct {
	net.Conn
	closeFn func(net.Conn) error
	calls   atomic.Int32
}

func (f *authorityDialFault) SyscallConn() (syscall.RawConn, error) {
	return f.Conn.(syscall.Conn).SyscallConn()
}
func (f *authorityDialFault) Close() error { f.calls.Add(1); return f.closeFn(f.Conn) }

func newAuthorityDialFixture(t *testing.T) (string, authorityPrivateDialOps) {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "ynx-ad-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	path := filepath.Join(dir, "s")
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	peerDone := make(chan struct{})
	t.Cleanup(func() { close(peerDone); _ = l.Close() })
	go func() {
		c, e := l.AcceptUnix()
		if e == nil {
			<-peerDone
			_ = c.Close()
		}
	}()
	ops := authorityPrivateDialOps{
		dial: func(ctx context.Context, path string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", path)
		},
		own:  native.OwnTransport,
		peer: checkPeerUID,
	}
	return path, ops
}

func TestAuthorityPrivateDialStopFencesBeforeSelection(t *testing.T) {
	path, ops := newAuthorityDialFixture(t)
	attempt := newAuthorityPrivateDialAttempt()
	entered, release := make(chan struct{}), make(chan struct{})
	ops.beforeDial = func() { close(entered); <-release }
	dial := ops.dial
	var calls atomic.Int32
	ops.dial = func(ctx context.Context, path string) (net.Conn, error) { calls.Add(1); return dial(ctx, path) }
	type result struct {
		conn *net.UnixConn
		err  error
	}
	results := make(chan result, 1)
	go func() {
		conn, err := attempt.openWithOps(context.Background(), path, uint32(os.Geteuid()), ops)
		results <- result{conn, err}
	}()
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("before-dial barrier not entered")
	}
	attempt.requestClose()
	close(release)
	select {
	case out := <-results:
		if out.conn != nil || !errors.Is(out.err, ErrDenied) {
			t.Fatalf("stopped open: %v %v", out.conn, out.err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("stopped open did not return")
	}
	if calls.Load() != 0 {
		t.Fatalf("dial selected after stop: %d", calls.Load())
	}
	if err := attempt.joinClose(); err != nil {
		t.Fatal(err)
	}
	attempt.mu.Lock()
	selected := attempt.dialSelected
	attempt.mu.Unlock()
	if selected {
		t.Fatal("dial selected despite prior stop")
	}
}

func TestAuthorityPrivateDialStaleSocketRetainsUnknown(t *testing.T) {
	dir, err := os.MkdirTemp("/tmp", "ynx-ad-stale-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	path := filepath.Join(dir, "s")
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	listener.SetUnlinkOnClose(false)
	if err := os.Chmod(path, 0600); err != nil {
		t.Fatal(err)
	}
	if err := listener.Close(); err != nil {
		t.Fatal(err)
	}
	attempt := newAuthorityPrivateDialAttempt()
	conn, err := attempt.open(context.Background(), path, uint32(os.Geteuid()))
	if conn != nil || err == nil {
		t.Fatalf("stale original: conn=%v err=%v", conn, err)
	}
	if !errors.Is(err, syscall.ECONNREFUSED) {
		t.Fatalf("stale socket did not reach expected connect refusal: %v", err)
	}
	if closeErr := attempt.joinClose(); !errors.Is(closeErr, err) || !errors.Is(closeErr, native.ErrTransportCloseUnknown) {
		t.Fatalf("internal dial failure was not retained: %v", closeErr)
	}
	attempt.mu.Lock()
	selected, unknown, raw := attempt.dialSelected, attempt.dialUnknown, attempt.raw
	attempt.mu.Unlock()
	if !selected || !unknown || raw != nil {
		t.Fatalf("stale dial status: selected=%v unknown=%v raw=%v", selected, unknown, raw)
	}
	authorityPrivateDialCustody.Lock()
	_, held := authorityPrivateDialCustody.live[attempt]
	authorityPrivateDialCustody.Unlock()
	if !held {
		t.Fatal("unwitnessed dial original lost custody")
	}
}

func TestAuthorityPrivateDialOriginalCloseWitness(t *testing.T) {
	for _, mode := range []string{"uid-rejected", "close-error", "stop-during-peer", "peer-goexit"} {
		t.Run(mode, func(t *testing.T) {
			path, ops := newAuthorityDialFixture(t)
			attempt := newAuthorityPrivateDialAttempt()
			first := errors.New("PUBLIC original Unix close error")
			peerErr := errors.New("PUBLIC peer identity rejected")
			fault := &authorityDialFault{closeFn: func(c net.Conn) error {
				if err := c.Close(); err != nil {
					return err
				}
				if mode == "close-error" {
					return first
				}
				return nil
			}}
			ops.own = func(c net.Conn) (*native.OwnedTransport, error) { fault.Conn = c; return native.OwnTransport(fault) }
			entered, release := make(chan struct{}), make(chan struct{})
			ops.peer = func(c net.Conn, uid uint32) error {
				switch mode {
				case "uid-rejected":
					return peerErr
				case "stop-during-peer":
					close(entered)
					<-release
				case "peer-goexit":
					runtime.Goexit()
				}
				return checkPeerUID(c, uid)
			}
			type openResult struct {
				conn *net.UnixConn
				err  error
			}
			result := make(chan openResult, 1)
			ended := make(chan struct{})
			go func() {
				defer close(ended)
				c, e := attempt.openWithOps(context.Background(), path, uint32(os.Geteuid()), ops)
				result <- openResult{c, e}
			}()
			if mode == "stop-during-peer" {
				select {
				case <-entered:
				case <-time.After(time.Second):
					t.Fatal("peer check not entered")
				}
				if err := attempt.close(); !errors.Is(err, native.ErrTransportClosePending) {
					t.Fatalf("in-flight stop: %v", err)
				}
				close(release)
			}
			select {
			case <-ended:
			case <-time.After(3 * time.Second):
				t.Fatal("open did not retire")
			}
			if mode == "peer-goexit" {
				if err := attempt.joinClose(); !errors.Is(err, native.ErrTransportCloseUnknown) || fault.calls.Load() != 0 {
					t.Fatalf("peer Goexit: %v calls=%d", err, fault.calls.Load())
				}
			} else {
				got := <-result
				if mode == "uid-rejected" && !errors.Is(got.err, peerErr) {
					t.Fatalf("peer cause: %v", got.err)
				}
				if mode == "stop-during-peer" && (got.conn != nil || !errors.Is(got.err, ErrDenied)) {
					t.Fatalf("stopped attempt: %v %v", got.conn, got.err)
				}
				if mode == "close-error" && (got.conn == nil || got.err != nil) {
					t.Fatalf("opened original: %v", got.err)
				}
				err := attempt.joinClose()
				if mode == "close-error" {
					if !errors.Is(err, first) || !errors.Is(err, native.ErrTransportCloseUnknown) {
						t.Fatalf("close first cause: %v", err)
					}
				} else if err != nil {
					t.Fatalf("close: %v", err)
				}
				_ = attempt.close()
				if fault.calls.Load() != 1 {
					t.Fatalf("physical close calls %d", fault.calls.Load())
				}
			}
			authorityPrivateDialCustody.Lock()
			_, held := authorityPrivateDialCustody.live[attempt]
			authorityPrivateDialCustody.Unlock()
			if held != (mode == "close-error" || mode == "peer-goexit") {
				t.Fatalf("custody=%v", held)
			}
		})
	}
}
