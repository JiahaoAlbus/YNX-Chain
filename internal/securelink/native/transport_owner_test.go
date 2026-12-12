package native

import (
	"errors"
	"net"
	"runtime"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

type publicFaultSocket struct {
	net.Conn
	closeFn func(net.Conn) error
}

func (f *publicFaultSocket) Close() error { return f.closeFn(f.Conn) }
func (f *publicFaultSocket) SyscallConn() (syscall.RawConn, error) {
	return f.Conn.(syscall.Conn).SyscallConn()
}

type publicProbeFaultSocket struct {
	net.Conn
	probe  func() (syscall.RawConn, error)
	closes atomic.Int32
}

func (f *publicProbeFaultSocket) SyscallConn() (syscall.RawConn, error) { return f.probe() }
func (f *publicProbeFaultSocket) Close() error {
	f.closes.Add(1)
	return f.Conn.Close()
}

func TestOwnedTransportPartialProbeRetainsOriginal(t *testing.T) {
	for _, mode := range []string{"error", "panic"} {
		t.Run(mode, func(t *testing.T) {
			cause := errors.New("PUBLIC probe failure")
			f := &publicProbeFaultSocket{Conn: publicSocketPair(t)}
			f.probe = func() (syscall.RawConn, error) {
				if mode == "panic" {
					panic(cause)
				}
				return nil, cause
			}
			owner, err := OwnTransport(f)
			if owner == nil || !errors.Is(err, cause) {
				t.Fatalf("partial and cause: %v %v", owner, err)
			}
			ownedTransportCustody.Lock()
			_, held := ownedTransportCustody.live[owner.state]
			ownedTransportCustody.Unlock()
			if !held {
				t.Fatal("partial original was not held")
			}
			if same, err := OwnTransport(owner); same != owner || !errors.Is(err, cause) {
				t.Fatalf("rewrap: %v", err)
			}
			if _, err := owner.SyscallConn(); !errors.Is(err, cause) {
				t.Fatalf("probe error lost: %v", err)
			}
			if err := owner.Close(); err != nil {
				t.Fatal(err)
			}
			if err := owner.Close(); err != nil || f.closes.Load() != 1 || !owner.CloseStatus().Confirmed {
				t.Fatalf("first close: %v, calls %d", err, f.closes.Load())
			}
			ownedTransportCustody.Lock()
			_, held = ownedTransportCustody.live[owner.state]
			ownedTransportCustody.Unlock()
			if held {
				t.Fatal("confirmed close retained")
			}
		})
	}
	a, b := net.Pipe()
	defer b.Close()
	owner, err := OwnTransport(a)
	if owner == nil || err == nil || err.Error() != "securelink: native TLS requires a pollable OS socket" {
		t.Fatalf("nonpollable partial: %v", err)
	}
	if err := owner.Close(); err != nil {
		t.Fatal(err)
	}
}

func publicSocketPair(t *testing.T) net.Conn {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	peer := make(chan net.Conn, 1)
	go func() {
		c, e := listener.Accept()
		if e == nil {
			peer <- c
		}
	}()
	conn, err := net.DialTimeout("tcp", listener.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	select {
	case p := <-peer:
		t.Cleanup(func() { _ = p.Close() })
	case <-time.After(time.Second):
		_ = conn.Close()
		t.Fatal("actual loopback peer did not accept")
	}
	return conn
}

func TestOwnedTransportActualSocketFirstClose(t *testing.T) {
	for _, mode := range []string{"success", "reported-error", "panic", "goexit", "blocked"} {
		t.Run(mode, func(t *testing.T) {
			original := publicSocketPair(t)
			first := errors.New("PUBLIC injected original close failure")
			var calls atomic.Int32
			entered, release := make(chan struct{}), make(chan struct{})
			fault := &publicFaultSocket{Conn: original, closeFn: func(c net.Conn) error {
				calls.Add(1)
				switch mode {
				case "reported-error":
					if err := c.Close(); err != nil {
						return err
					}
					return first // Actual Close returned; observation is fault-injected.
				case "panic":
					panic(first)
				case "goexit":
					runtime.Goexit()
				case "blocked":
					close(entered)
					<-release
				}
				return c.Close()
			}}
			owner, err := OwnTransport(fault)
			if err != nil {
				t.Fatal(err)
			}
			copy := *owner
			if again, err := OwnTransport(&copy); err != nil || again.state != owner.state {
				t.Fatal("copy did not share original owner")
			}
			if owner.CloseDone() == nil || owner.CloseDone() != copy.CloseDone() {
				t.Fatal("copies must observe the same original close")
			}
			select {
			case <-owner.CloseDone():
				t.Fatal("unselected close was reported complete")
			default:
			}
			done := make(chan error, 1)
			ended := make(chan struct{})
			go func() { defer close(ended); done <- owner.Close() }()
			if mode == "blocked" {
				<-entered
				if err := copy.Close(); !errors.Is(err, ErrTransportClosePending) {
					t.Fatalf("in-flight close: %v", err)
				}
				if status := copy.CloseStatus(); !status.Started || status.Returned || status.Confirmed {
					t.Fatalf("premature status: %+v", status)
				}
				select {
				case <-copy.CloseDone():
					t.Fatal("in-flight close was reported complete")
				default:
				}
				close(release)
			}
			<-ended
			select {
			case <-owner.CloseDone():
			case <-time.After(time.Second):
				t.Fatal("original close result was not published")
			}
			var closeErr error
			select {
			case closeErr = <-done:
			default:
			}
			status := copy.CloseStatus()
			if calls.Load() != 1 || !status.Started {
				t.Fatalf("close selected %d times: %+v", calls.Load(), status)
			}
			switch mode {
			case "success", "blocked":
				if closeErr != nil || !status.Returned || !status.Confirmed || copy.Close() != nil {
					t.Fatalf("confirmed close: %+v %v", status, closeErr)
				}
			case "reported-error":
				if !errors.Is(closeErr, first) || !errors.Is(copy.Close(), first) || !status.Returned || status.Confirmed {
					t.Fatalf("lost first close error: %+v %v", status, closeErr)
				}
			case "panic":
				if !errors.Is(closeErr, first) || !errors.Is(copy.Close(), first) || status.Returned || status.Confirmed {
					t.Fatalf("lost panic cause: %+v %v", status, closeErr)
				}
			case "goexit":
				if !errors.Is(copy.Close(), ErrTransportCloseUnknown) || status.Returned || status.Confirmed {
					t.Fatalf("Goexit fabricated close: %+v", status)
				}
			}
			if calls.Load() != 1 {
				t.Fatalf("original close repeated %d times", calls.Load())
			}
		})
	}
}
