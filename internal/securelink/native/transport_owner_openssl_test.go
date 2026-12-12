//go:build securelink_openssl && cgo

package native

import (
	"context"
	"errors"
	"net"
	"runtime"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

type publicControlFaultRaw struct {
	syscall.RawConn
	mode  string
	cause error
}

func (r *publicControlFaultRaw) Control(func(uintptr)) error {
	if r.mode == "panic" {
		panic(r.cause)
	}
	runtime.Goexit()
	return nil
}

type publicControlFaultSocket struct {
	*publicFaultSocket
	mode  string
	cause error
}

func (f *publicControlFaultSocket) SyscallConn() (syscall.RawConn, error) {
	raw, err := f.publicFaultSocket.SyscallConn()
	if err != nil {
		return nil, err
	}
	return &publicControlFaultRaw{RawConn: raw, mode: f.mode, cause: f.cause}, nil
}

func TestOwnedTransportHandshakeControlAbnormalUnlocksContext(t *testing.T) {
	f := fixture(t)
	for _, mode := range []string{"panic", "goexit"} {
		t.Run(mode, func(t *testing.T) {
			client := mustContext(t, f.config("client", "adapter.ynx.test", false))
			cause := errors.New("PUBLIC Control panic")
			closeCause := errors.New("PUBLIC original close failure")
			var calls atomic.Int32
			fault := &publicFaultSocket{Conn: publicSocketPair(t), closeFn: func(c net.Conn) error {
				calls.Add(1)
				if err := c.Close(); err != nil {
					return err
				}
				return closeCause
			}}
			owner, err := OwnTransport(&publicControlFaultSocket{publicFaultSocket: fault, mode: mode, cause: cause})
			if err != nil {
				t.Fatal(err)
			}
			done := make(chan struct{})
			panics := make(chan any, 1)
			go func() {
				defer close(done)
				defer func() {
					if value := recover(); value != nil {
						panics <- value
					}
				}()
				_, _ = client.Client(context.Background(), owner)
			}()
			select {
			case <-done:
			case <-time.After(time.Second):
				t.Fatal("handshake did not retire")
			}
			if mode == "panic" {
				select {
				case value := <-panics:
					if value != cause {
						t.Fatalf("panic cause: %v", value)
					}
				default:
					t.Fatal("panic was lost")
				}
			}
			closed := make(chan error, 1)
			go func() { closed <- client.Close() }()
			select {
			case err := <-closed:
				if err != nil {
					t.Fatal(err)
				}
			case <-time.After(time.Second):
				t.Fatal("Context.Close blocked after Control")
			}
			status := owner.CloseStatus()
			if calls.Load() != 1 || !status.Returned || status.Confirmed || !errors.Is(status.FirstError, closeCause) || !errors.Is(status.FirstError, ErrTransportCloseUnknown) {
				t.Fatalf("close custody: calls=%d %+v", calls.Load(), status)
			}
			_ = owner.Close()
			if calls.Load() != 1 {
				t.Fatal("original socket was closed twice")
			}
		})
	}
}

type publicDeadlineFaultSocket struct {
	*publicFaultSocket
	err error
}

func (f *publicDeadlineFaultSocket) SetDeadline(time.Time) error { return f.err }

func TestOwnedTransportHandshakeEarlyReturnClosesOnce(t *testing.T) {
	f := fixture(t)
	for _, mode := range []string{"cancelled", "cancelled-close-error", "closed-context", "deadline-error", "deadline-close-error"} {
		t.Run(mode, func(t *testing.T) {
			client := mustContext(t, f.config("client", "adapter.ynx.test", false))
			ctx := context.Background()
			if mode == "cancelled" || mode == "cancelled-close-error" {
				cancelled, cancel := context.WithCancel(ctx)
				cancel()
				ctx = cancelled
			}
			if mode == "closed-context" {
				_ = client.Close()
			}
			closeCause := errors.New("PUBLIC original close error")
			deadlineCause := errors.New("PUBLIC deadline failure")
			var calls atomic.Int32
			fault := &publicFaultSocket{Conn: publicSocketPair(t), closeFn: func(c net.Conn) error {
				calls.Add(1)
				if err := c.Close(); err != nil {
					return err
				}
				if mode == "cancelled-close-error" || mode == "deadline-close-error" {
					return closeCause
				}
				return nil
			}}
			var original net.Conn = fault
			if mode == "deadline-error" || mode == "deadline-close-error" {
				original = &publicDeadlineFaultSocket{publicFaultSocket: fault, err: deadlineCause}
			}
			owner, err := OwnTransport(original)
			if err != nil {
				t.Fatal(err)
			}
			conn, err := client.Client(ctx, owner)
			if conn != nil {
				t.Fatal("early failure returned a connection")
			}
			want := context.Canceled
			if mode == "closed-context" {
				want = net.ErrClosed
			}
			if mode == "deadline-error" || mode == "deadline-close-error" {
				want = deadlineCause
			}
			if !errors.Is(err, want) {
				t.Fatalf("original failure lost: %v", err)
			}
			status := owner.CloseStatus()
			if calls.Load() != 1 || !status.Started || !status.Returned {
				t.Fatalf("original close: calls=%d status=%+v", calls.Load(), status)
			}
			if mode == "cancelled-close-error" || mode == "deadline-close-error" {
				if !errors.Is(err, closeCause) || !errors.Is(err, ErrTransportCloseUnknown) || status.Confirmed {
					t.Fatalf("close debt lost: %v %+v", err, status)
				}
			} else if !status.Confirmed {
				t.Fatalf("successful close unconfirmed: %+v", status)
			}
			_ = owner.Close()
			if calls.Load() != 1 {
				t.Fatal("original socket closed twice")
			}
		})
	}
}

// The TCP socket, native TLS handshake and poller are real. Only the first
// close result is injected per socket; no production certificate is used.
func TestOwnedTransportNativeTLSCloseCustody(t *testing.T) {
	for _, mode := range []string{"success-blocked-read", "reported-error", "panic", "goexit", "pending-write-close-error", "pending-write-close-success"} {
		t.Run(mode, func(t *testing.T) {
			f := fixture(t)
			server := mustContext(t, f.config("server", "pay.ynx.test", true))
			client := mustContext(t, f.config("client", "adapter.ynx.test", false))
			listener, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = listener.Close() })
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			serverResult := make(chan handshakeResult, 1)
			go func() {
				raw, err := listener.Accept()
				if err != nil {
					serverResult <- handshakeResult{err: err}
					return
				}
				conn, err := server.Server(ctx, raw)
				if err != nil {
					_ = raw.Close()
				}
				serverResult <- handshakeResult{conn: conn, err: err}
			}()
			raw, err := net.DialTimeout("tcp", listener.Addr().String(), time.Second)
			if err != nil {
				t.Fatal(err)
			}
			first := errors.New("PUBLIC injected TLS transport close")
			var calls atomic.Int32
			entered, release := make(chan struct{}), make(chan struct{})
			fault := &publicFaultSocket{Conn: raw, closeFn: func(c net.Conn) error {
				calls.Add(1)
				switch mode {
				case "success-blocked-read":
					close(entered)
					<-release
				case "reported-error", "pending-write-close-error":
					if err := c.Close(); err != nil {
						return err
					}
					return first
				case "panic":
					panic(first)
				case "goexit":
					runtime.Goexit()
				}
				return c.Close()
			}}
			owner, err := OwnTransport(fault)
			if err != nil {
				t.Fatal(err)
			}
			c, clientErr := client.Client(ctx, owner)
			s := <-serverResult
			if s.err != nil || clientErr != nil {
				t.Fatalf("actual TLS handshake server=%v client=%v", s.err, clientErr)
			}
			t.Cleanup(func() { _ = s.conn.Close() })
			if !c.Snapshot().Verified {
				t.Fatal("actual original endpoint not verified")
			}
			alias := *c
			if mode == "pending-write-close-error" || mode == "pending-write-close-success" {
				if err := raw.(*net.TCPConn).SetWriteBuffer(1024); err != nil {
					t.Fatal(err)
				}
				_ = c.SetWriteDeadline(time.Now().Add(20 * time.Millisecond))
				input := make([]byte, 8<<20)
				input[0], input[len(input)-1] = 0x51, 0xa7
				_, err := c.Write(input)
				var timeout net.Error
				if !errors.As(err, &timeout) || !timeout.Timeout() {
					t.Fatalf("expected incomplete TLS write: %v", err)
				}
				runtime.GC()
				c.mu.Lock()
				pin := c.writePin
				c.mu.Unlock()
				nativeWriteCustody.Lock()
				_, retained := nativeWriteCustody.live[c.connection]
				nativeWriteCustody.Unlock()
				if mode == "pending-write-close-error" {
					if pin == nil || len(pin.data) != len(input) || pin.data[0] != 0x51 || pin.data[len(input)-1] != 0xa7 {
						t.Fatal("unknown close discarded original pinned write bytes")
					}
					if !retained || c.CloseStatus().NativeReleased || !errors.Is(alias.Close(), first) || calls.Load() != 1 {
						t.Fatalf("unknown write close lost custody or retried: retained=%v status=%+v calls=%d", retained, c.CloseStatus(), calls.Load())
					}
					if _, err := c.Write([]byte("new write")); !errors.Is(err, net.ErrClosed) {
						t.Fatalf("unknown close accepted later write: %v", err)
					}
					c.mu.Lock()
					same := c.writePin == pin
					c.mu.Unlock()
					if !same {
						t.Fatal("later write replaced original pinned buffer")
					}
				} else if pin != nil || retained || !c.CloseStatus().NativeReleased || alias.Close() != nil || calls.Load() != 1 {
					t.Fatalf("confirmed close retained native write pin: retained=%v status=%+v calls=%d", retained, c.CloseStatus(), calls.Load())
				}
				return
			}
			if _, err := c.Write([]byte("x")); err != nil {
				t.Fatal(err)
			}
			var one [1]byte
			if _, err := s.conn.Read(one[:]); err != nil || one[0] != 'x' {
				t.Fatalf("original TLS write: %q %v", one, err)
			}
			c.mu.Lock()
			pinAfterWrite := c.writePin
			c.mu.Unlock()
			nativeWriteCustody.Lock()
			_, retainedAfterWrite := nativeWriteCustody.live[c.connection]
			nativeWriteCustody.Unlock()
			if pinAfterWrite != nil || retainedAfterWrite {
				t.Fatal("successful open write retained the temporary pin")
			}
			readDone := make(chan error, 1)
			if mode == "success-blocked-read" {
				go func() { _, err := c.Read(make([]byte, 1)); readDone <- err }()
				deadline := time.Now().Add(time.Second)
				for c.readMu.TryLock() {
					c.readMu.Unlock()
					if time.Now().After(deadline) {
						t.Fatal("original read did not enter")
					}
					runtime.Gosched()
				}
			}
			done := make(chan error, 1)
			ended := make(chan struct{})
			go func() { defer close(ended); done <- c.Close() }()
			if mode == "success-blocked-read" {
				<-entered
				if c.Snapshot().Verified {
					t.Fatal("closing socket retained current TLS identity")
				}
				if _, err := alias.PeerSPKIDER(); !errors.Is(err, net.ErrClosed) {
					t.Fatalf("closing endpoint supplied peer key: %v", err)
				}
				if err := alias.Close(); !errors.Is(err, ErrTransportClosePending) {
					t.Fatalf("concurrent close: %v", err)
				}
				close(release)
			}
			<-ended
			var closeErr error
			select {
			case closeErr = <-done:
			default:
			}
			status := alias.CloseStatus()
			if calls.Load() != 1 || c.Snapshot().Verified {
				t.Fatalf("close/current mismatch: calls=%d status=%+v", calls.Load(), status)
			}
			if mode == "success-blocked-read" {
				if closeErr != nil || !status.Transport.Confirmed || !status.NativeReleased || alias.Close() != nil {
					t.Fatalf("close not confirmed: %+v %v", status, closeErr)
				}
				select {
				case err := <-readDone:
					if err == nil {
						t.Fatal("blocked read returned success after close")
					}
				case <-time.After(time.Second):
					t.Fatal("physical close did not wake the native read")
				}
			} else {
				if status.Transport.Confirmed || status.NativeReleased || !errors.Is(alias.Close(), ErrTransportCloseUnknown) {
					t.Fatalf("unknown close released original: %+v %v", status, closeErr)
				}
				if mode != "goexit" && !errors.Is(closeErr, first) {
					t.Fatalf("lost original close cause: %v", closeErr)
				}
				nativeConnectionCloseCustody.Lock()
				_, retained := nativeConnectionCloseCustody.live[c.connection]
				nativeConnectionCloseCustody.Unlock()
				if !retained {
					t.Fatal("unknown native state lost original custody")
				}
			}
			if calls.Load() != 1 {
				t.Fatalf("underlying TCP close repeated %d times", calls.Load())
			}
		})
	}
}
