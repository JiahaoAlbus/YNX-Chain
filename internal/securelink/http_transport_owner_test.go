package securelink

import (
	"errors"
	"net"
	"runtime"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/securelink/native"
)

type httpDeadlineBarrierConn struct {
	net.Conn
	mu      sync.Mutex
	values  []time.Time
	entered chan struct{}
	release chan struct{}
}

type httpDeadlineGoexitConn struct{ *httpDeadlineBarrierConn }

func (*httpDeadlineGoexitConn) Close() error {
	runtime.Goexit()
	return nil
}

func (c *httpDeadlineBarrierConn) SyscallConn() (syscall.RawConn, error) {
	return c.Conn.(syscall.Conn).SyscallConn()
}
func (c *httpDeadlineBarrierConn) SetReadDeadline(v time.Time) error {
	c.mu.Lock()
	first := len(c.values) == 0
	if !first {
		c.values = append(c.values, v)
	}
	c.mu.Unlock()
	if first {
		close(c.entered)
		<-c.release
		c.mu.Lock()
		c.values = append(c.values, v)
		c.mu.Unlock()
	}
	return c.Conn.SetReadDeadline(v)
}

var errHTTPPublicClose = errors.New("PUBLIC injected original socket close result")
var errHTTPPublicProbe = errors.New("PUBLIC injected original socket probe result")

type httpPublicFaultConn struct {
	net.Conn
	calls   atomic.Int32
	entered chan struct{}
	release chan struct{}
	probe   bool
	goexit  bool
}

func (c *httpPublicFaultConn) SyscallConn() (syscall.RawConn, error) {
	if c.probe {
		return nil, errHTTPPublicProbe
	}
	return c.Conn.(syscall.Conn).SyscallConn()
}
func (c *httpPublicFaultConn) Close() error {
	c.calls.Add(1)
	if c.goexit {
		runtime.Goexit()
	}
	if c.entered != nil {
		close(c.entered)
		<-c.release
	}
	if err := c.Conn.Close(); err != nil {
		return err
	}
	return errHTTPPublicClose // actual close occurred; observed result remains uncertain
}

func TestHTTPPendingCloseGoexitRetainsOriginal(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	client, err := net.DialTimeout("tcp", listener.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	raw, err := listener.Accept()
	if err != nil {
		t.Fatal(err)
	}
	fault := &httpPublicFaultConn{Conn: raw, goexit: true}
	owned, err := native.OwnTransport(fault)
	if err != nil {
		t.Fatal(err)
	}
	p := &pendingConn{raw: owned}
	done := make(chan struct{})
	go func() { defer close(done); _ = p.Close() }()
	<-done
	pendingConnUnknownCustody.Lock()
	_, retained := pendingConnUnknownCustody.live[p]
	pendingConnUnknownCustody.Unlock()
	if !retained || !owned.CloseStatus().Started || owned.CloseStatus().Confirmed {
		t.Fatalf("unknown original close not retained: %+v", owned.CloseStatus())
	}
	if err := p.Close(); !errors.Is(err, native.ErrTransportCloseUnknown) || fault.calls.Load() != 1 {
		t.Fatalf("unknown close retried or washed: error=%v calls=%d", err, fault.calls.Load())
	}
}

type httpPublicFaultListener struct {
	net.Listener
	fault *httpPublicFaultConn
}

func (l *httpPublicFaultListener) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	l.fault.Conn = c
	return l.fault, nil
}

func TestHTTPSharedTransportOwner(t *testing.T) {
	for _, mode := range []string{"close-inflight", "probe-partial"} {
		t.Run(mode, func(t *testing.T) {
			listener, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			defer listener.Close()
			fault := &httpPublicFaultConn{probe: mode == "probe-partial"}
			if mode == "close-inflight" {
				fault.entered, fault.release = make(chan struct{}), make(chan struct{})
			}
			l := &secureListener{Listener: &httpPublicFaultListener{Listener: listener, fault: fault}, owner: &HTTPServer{}}
			type accepted struct {
				conn net.Conn
				err  error
			}
			result := make(chan accepted, 1)
			go func() { c, err := l.Accept(); result <- accepted{c, err} }()
			client, err := net.DialTimeout("tcp", listener.Addr().String(), time.Second)
			if err != nil {
				t.Fatal(err)
			}
			defer client.Close()
			got := <-result
			if mode == "probe-partial" {
				if got.conn != nil || !errors.Is(got.err, errHTTPPublicProbe) || !errors.Is(got.err, errHTTPPublicClose) || fault.calls.Load() != 1 {
					t.Fatalf("partial owner lost probe/close cause: conn=%v err=%v calls=%d", got.conn, got.err, fault.calls.Load())
				}
				return
			}
			if got.err != nil || got.conn == nil {
				t.Fatal(got.err)
			}
			first := make(chan error, 1)
			go func() { first <- got.conn.Close() }()
			<-fault.entered
			if err := got.conn.Close(); !errors.Is(err, native.ErrTransportClosePending) {
				t.Fatalf("concurrent close returned %v", err)
			}
			close(fault.release)
			if err := <-first; !errors.Is(err, errHTTPPublicClose) {
				t.Fatalf("first close cause lost: %v", err)
			}
			if err := got.conn.Close(); !errors.Is(err, errHTTPPublicClose) || fault.calls.Load() != 1 {
				t.Fatalf("original close retried or washed: err=%v calls=%d", err, fault.calls.Load())
			}
		})
	}
}

func TestHTTPRestoreDeadlineDoesNotOverwriteConcurrentUpdate(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	client, err := net.DialTimeout("tcp", listener.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	server, err := listener.Accept()
	if err != nil {
		t.Fatal(err)
	}
	fault := &httpDeadlineBarrierConn{Conn: server, entered: make(chan struct{}), release: make(chan struct{})}
	defer func() {
		select {
		case <-fault.release:
		default:
			close(fault.release)
		}
	}()
	owner, err := native.OwnTransport(fault)
	if err != nil {
		t.Fatal(err)
	}
	defer owner.Close()
	old := time.Now().Add(2 * time.Second)
	newer := old.Add(time.Minute)
	c := &pendingConn{raw: owner, readDeadline: old}
	restored := make(chan error, 1)
	go func() { restored <- c.restoreDeadlines() }()
	<-fault.entered
	updated := make(chan error, 1)
	go func() { updated <- c.SetReadDeadline(newer) }()
	// An update started during restore must not overtake the older deadline.
	select {
	case err := <-updated:
		t.Fatalf("new deadline passed an in-flight restore: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	close(fault.release)
	if err := <-restored; err != nil {
		t.Fatal(err)
	}
	if err := <-updated; err != nil {
		t.Fatal(err)
	}
	fault.mu.Lock()
	defer fault.mu.Unlock()
	if len(fault.values) != 2 || !fault.values[0].Equal(old) || !fault.values[1].Equal(newer) {
		t.Fatalf("deadline order changed: %v", fault.values)
	}
}

func TestHTTPHandshakeAbnormalReturnRetainsOriginal(t *testing.T) {
	for _, mode := range []string{"panic", "goexit"} {
		t.Run(mode, func(t *testing.T) {
			listener, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			defer listener.Close()
			client, err := net.DialTimeout("tcp", listener.Addr().String(), time.Second)
			if err != nil {
				t.Fatal(err)
			}
			defer client.Close()
			raw, err := listener.Accept()
			if err != nil {
				t.Fatal(err)
			}
			owned, err := native.OwnTransport(raw)
			if err != nil {
				t.Fatal(err)
			}
			p := &pendingConn{raw: owned}
			finished := make(chan struct{})
			go func() {
				defer close(finished)
				_, _ = p.secureWith(func() (*native.Conn, error) {
					if mode == "goexit" {
						runtime.Goexit()
					}
					panic(errHTTPPublicProbe)
				})
			}()
			<-finished
			conn, err := p.secureWith(func() (*native.Conn, error) {
				t.Error("abnormal handshake was repeated")
				return nil, nil
			})
			if conn != nil || !errors.Is(err, native.ErrTransportCloseUnknown) || (mode == "panic" && !errors.Is(err, errHTTPPublicProbe)) {
				t.Fatalf("abnormal handshake appeared successful: conn=%v err=%v", conn, err)
			}
			pendingConnUnknownCustody.Lock()
			_, retained := pendingConnUnknownCustody.live[p]
			pendingConnUnknownCustody.Unlock()
			if !retained || owned.CloseStatus().Started {
				t.Fatal("original uncertain socket was lost or closed again")
			}
			if err := p.Close(); !errors.Is(err, native.ErrTransportCloseUnknown) || !owned.CloseStatus().Confirmed {
				t.Fatalf("successful socket close washed abnormal handshake: error=%v status=%+v", err, owned.CloseStatus())
			}
			pendingConnUnknownCustody.Lock()
			_, retained = pendingConnUnknownCustody.live[p]
			pendingConnUnknownCustody.Unlock()
			if !retained {
				t.Fatal("unknown handshake was released after socket close")
			}
		})
	}
}

func TestHTTPHandshakeCloseRaceDoesNotReturnRetired(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	client, err := net.DialTimeout("tcp", listener.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	raw, err := listener.Accept()
	if err != nil {
		t.Fatal(err)
	}
	barrier := &httpDeadlineBarrierConn{Conn: raw, entered: make(chan struct{}), release: make(chan struct{})}
	owned, err := native.OwnTransport(&httpDeadlineGoexitConn{barrier})
	if err != nil {
		t.Fatal(err)
	}
	gate, err := NewGate(fixturePolicy())
	if err != nil {
		t.Fatal(err)
	}
	p := &pendingConn{raw: owned, owner: &HTTPServer{gate: gate}}
	type handshakeResult struct {
		conn *native.Conn
		err  error
	}
	result := make(chan handshakeResult, 1)
	go func() {
		conn, err := p.secureWith(func() (*native.Conn, error) { return &native.Conn{}, nil })
		result <- handshakeResult{conn, err}
	}()
	<-barrier.entered
	closed := make(chan struct{})
	go func() { defer close(closed); _ = p.Close() }()
	<-closed
	close(barrier.release)
	got := <-result
	if got.conn != nil || !errors.Is(got.err, native.ErrTransportCloseUnknown) {
		t.Fatalf("retired handshake appeared usable: conn=%v err=%v", got.conn, got.err)
	}
	if conn, err := p.secureWith(func() (*native.Conn, error) { return nil, nil }); conn != nil || !errors.Is(err, native.ErrTransportCloseUnknown) {
		t.Fatalf("later secure lost the original close failure: conn=%v err=%v", conn, err)
	}
}
