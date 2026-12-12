//go:build securelink_openssl && cgo

package securelink

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/securelink/native"
)

func TestTransportAbnormalDialReservationFencesNextAcquire(t *testing.T) {
	transport := &Transport{slots: make(chan struct{}, 1), all: make(map[*native.Conn]bool)}
	cause := errors.New("PUBLIC controlled abnormal dial")
	transport.mu.Lock()
	if !transport.reserveDialLocked() {
		transport.mu.Unlock()
		t.Fatal("initial reservation")
	}
	started := make(chan struct{})
	done := make(chan struct{})
	go func() { close(started); transport.finishDialReservation(true, false, cause); close(done) }()
	<-started
	acquired := make(chan error, 1)
	go func() { _, err := transport.acquire(context.Background()); acquired <- err }()
	transport.mu.Unlock()
	select {
	case err := <-acquired:
		if !errors.Is(err, ErrBounds) && !errors.Is(err, ErrUnavailable) {
			t.Fatalf("next acquire passed fence: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("acquire blocked")
	}
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("reservation did not finish")
	}
	transport.mu.Lock()
	err, count := transport.closeErr, transport.dialReservations
	transport.mu.Unlock()
	if count != 0 || !errors.Is(err, native.ErrTransportCloseUnknown) || !errors.Is(err, cause) {
		t.Fatalf("atomic failure/release: count=%d err=%v", count, err)
	}
	if _, err := transport.acquire(context.Background()); !errors.Is(err, ErrUnavailable) || !errors.Is(err, cause) {
		t.Fatalf("unknown gate: %v", err)
	}
}

func TestTransportCapacityTransferredConnectionNotDoubleCounted(t *testing.T) {
	transport, _ := newTransportClosePair(t, func(raw net.Conn) net.Conn { return raw })
	transport.slots = make(chan struct{}, 2)
	// Model two acquire calls in their precise transfer window. The first has
	// already installed its real TLS connection in all but has not yet
	// returned from acquire. The second needs one new socket reservation.
	transport.mu.Lock()
	transport.acquiring = 2
	admitted := transport.reserveDialLocked()
	count := len(transport.all) + transport.dialReservations
	extra := transport.reserveDialLocked()
	transport.dialReservations--
	transport.acquiring = 0
	transport.mu.Unlock()
	if !admitted || extra || count != 2 {
		t.Fatalf("capacity: admitted=%v extra=%v count=%d", admitted, extra, count)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := transport.CloseContext(ctx); err != nil {
		t.Fatal(err)
	}
}

func TestTransportCapacityTwoActualConcurrentRequests(t *testing.T) {
	f := newTLSFixture(t)
	serverGate, err := NewGate(f.policy(true))
	if err != nil {
		t.Fatal(err)
	}
	entered := make(chan struct{}, 2)
	release := make(chan struct{})
	var releaseOnce sync.Once
	t.Cleanup(func() { releaseOnce.Do(func() { close(release) }) })
	server, err := NewHTTPServer(HTTPServerConfig{TLS: f.config(true), Gate: serverGate, EdgeID: "pay-adapter", Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		entered <- struct{}{}
		<-release
		_, _ = io.WriteString(w, "ok")
	})})
	if err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	serverDone := make(chan error, 1)
	go func() { serverDone <- server.Serve(listener) }()
	t.Cleanup(func() { _ = server.Close(); <-serverDone })
	clientGate, err := NewGate(f.policy(false))
	if err != nil {
		t.Fatal(err)
	}
	transport, err := NewTransport(HTTPClientConfig{TLS: f.config(false), Gate: clientGate, EdgeID: "pay-adapter", Address: listener.Addr().String(), Origin: "https://adapter.ynx.test", MaxConnections: 2})
	if err != nil {
		t.Fatal(err)
	}
	client := &http.Client{Transport: transport, Timeout: 5 * time.Second}
	results := make(chan error, 2)
	for i := 0; i < 2; i++ {
		go func() {
			resp, e := client.Get("https://adapter.ynx.test/settlement")
			if e == nil {
				_, e = io.ReadAll(resp.Body)
				_ = resp.Body.Close()
			}
			results <- e
		}()
	}
	for i := 0; i < 2; i++ {
		select {
		case <-entered:
		case <-time.After(3 * time.Second):
			t.Fatal("two real requests did not reach handlers")
		}
	}
	transport.mu.Lock()
	count := len(transport.all) + transport.dialReservations
	transport.mu.Unlock()
	if count != 2 {
		t.Fatalf("actual socket count=%d", count)
	}
	releaseOnce.Do(func() { close(release) })
	for i := 0; i < 2; i++ {
		if err := <-results; err != nil {
			t.Fatal(err)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := transport.CloseContext(ctx); err != nil {
		t.Fatal(err)
	}
}

type transportDeadlineBarrier struct {
	net.Conn
	armed            atomic.Bool
	once             sync.Once
	entered, release chan struct{}
}

func (c *transportDeadlineBarrier) SyscallConn() (syscall.RawConn, error) {
	return c.Conn.(syscall.Conn).SyscallConn()
}
func (c *transportDeadlineBarrier) SetDeadline(deadline time.Time) error {
	if c.armed.Load() {
		c.once.Do(func() { close(c.entered) })
		<-c.release
	}
	return c.Conn.SetDeadline(deadline)
}

func newTransportClosePair(t *testing.T, wrap func(net.Conn) net.Conn) (*Transport, *pooledConn) {
	t.Helper()
	return newTransportClosePairForFixture(t, newTLSFixture(t), wrap)
}

func newTransportClosePairForFixture(t *testing.T, f tlsFixture, wrap func(net.Conn) net.Conn) (*Transport, *pooledConn) {
	t.Helper()
	serverTLS, err := native.NewContext(f.config(true))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = serverTLS.Close() })
	clientTLS, err := native.NewContext(f.config(false))
	if err != nil {
		t.Fatal(err)
	}
	gate, err := NewGate(f.policy(false))
	if err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	type result struct {
		conn *native.Conn
		err  error
	}
	server := make(chan result, 1)
	go func() {
		raw, e := listener.Accept()
		if e != nil {
			server <- result{err: e}
			return
		}
		conn, e := serverTLS.Server(ctx, raw)
		server <- result{conn, e}
	}()
	raw, err := net.DialTimeout("tcp", listener.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	owner, err := native.OwnTransport(wrap(raw))
	if err != nil {
		t.Fatal(err)
	}
	conn, err := clientTLS.Client(ctx, owner)
	if err != nil {
		t.Fatal(err)
	}
	peer := <-server
	if peer.err != nil {
		t.Fatal(peer.err)
	}
	t.Cleanup(func() { _ = peer.conn.Close() })
	transport := &Transport{tls: clientTLS, gate: gate, idleTTL: time.Minute, all: map[*native.Conn]bool{conn: true}}
	return transport, &pooledConn{conn: conn}
}

func TestTransportDiscardFirstErrorBeforeClose(t *testing.T) {
	fault := &httpPublicFaultConn{}
	transport, pooled := newTransportClosePair(t, func(raw net.Conn) net.Conn { fault.Conn = raw; return fault })
	transport.discard(pooled)
	if fault.calls.Load() != 1 {
		t.Fatalf("original calls %d", fault.calls.Load())
	}
	transport.slots = make(chan struct{}, 1)
	if _, err := transport.acquire(context.Background()); !errors.Is(err, ErrUnavailable) || !errors.Is(err, errHTTPPublicClose) {
		t.Fatalf("unknown debt admitted new acquire: %v", err)
	}
	err := awaitTransportClose(t, transport)
	if !errors.Is(err, errHTTPPublicClose) || !errors.Is(err, native.ErrTransportCloseUnknown) || fault.calls.Load() != 1 {
		t.Fatalf("discard first cause: %v calls=%d", err, fault.calls.Load())
	}
	if err := transport.CloseContext(context.Background()); !errors.Is(err, errHTTPPublicClose) || fault.calls.Load() != 1 {
		t.Fatalf("observer lost original failure: %v", err)
	}
}

func TestTransportCloseGoexitRetainsCustody(t *testing.T) {
	fault := &httpPublicFaultConn{goexit: true}
	transport, _ := newTransportClosePair(t, func(raw net.Conn) net.Conn { fault.Conn = raw; return fault })
	err := awaitTransportClose(t, transport)
	if !errors.Is(err, native.ErrTransportCloseUnknown) || fault.calls.Load() != 1 {
		t.Fatalf("goexit custody: %v calls=%d", err, fault.calls.Load())
	}
	closingTransportCustody.Lock()
	_, held := closingTransportCustody.live[transport]
	closingTransportCustody.Unlock()
	if !held {
		t.Fatal("goexit lost original transport")
	}
}

func TestTransportCloseWaitsForDeadlineOperation(t *testing.T) {
	fault := &transportDeadlineBarrier{entered: make(chan struct{}), release: make(chan struct{})}
	transport, pooled := newTransportClosePair(t, func(raw net.Conn) net.Conn { fault.Conn = raw; return fault })
	transport.slots = make(chan struct{}, 1)
	fault.armed.Store(true)
	done := make(chan struct{})
	go func() { defer close(done); transport.put(pooled) }()
	select {
	case <-fault.entered:
	case <-time.After(time.Second):
		t.Fatal("original deadline call not entered")
	}
	if _, err := transport.acquire(context.Background()); !errors.Is(err, ErrBounds) {
		t.Fatalf("one-slot put debt admitted dial: %v", err)
	}
	if err := transport.Close(); !errors.Is(err, native.ErrTransportClosePending) {
		t.Fatalf("deadline in flight: %v", err)
	}
	close(fault.release)
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("deadline call did not retire")
	}
	if err := awaitTransportClose(t, transport); err != nil {
		t.Fatalf("finished deadline: %v", err)
	}
}

func TestTransportSecondActualRequestWhileFirstPutBlocked(t *testing.T) {
	f := newTLSFixture(t)
	fault := &transportDeadlineBarrier{entered: make(chan struct{}), release: make(chan struct{})}
	transport, first := newTransportClosePairForFixture(t, f, func(raw net.Conn) net.Conn { fault.Conn = raw; return fault })
	server := startHTTP(t, f)
	transport.edge = "pay-adapter"
	transport.address = server.address
	transport.origin = "adapter.ynx.test"
	transport.maxResponse = 1024
	transport.slots = make(chan struct{}, 2)
	fault.armed.Store(true)
	putDone := make(chan struct{})
	go func() { defer close(putDone); transport.put(first) }()
	select {
	case <-fault.entered:
	case <-time.After(3 * time.Second):
		t.Fatal("first original deadline not entered")
	}
	released := false
	defer func() {
		if !released {
			close(fault.release)
		}
	}()
	client := &http.Client{Transport: transport, Timeout: 3 * time.Second}
	response, err := client.Get("https://adapter.ynx.test/settlement")
	if err != nil {
		t.Fatalf("second actual request: %v", err)
	}
	body, err := io.ReadAll(response.Body)
	_ = response.Body.Close()
	if err != nil || response.StatusCode != http.StatusOK || string(body) != "protected-business-response" {
		t.Fatalf("second response status=%d body=%q err=%v", response.StatusCode, body, err)
	}
	transport.mu.Lock()
	_, firstHeld := transport.all[first.conn]
	count := len(transport.all) + transport.dialReservations
	transport.mu.Unlock()
	if !firstHeld || count != 2 {
		t.Fatalf("original/maximum: first=%v count=%d", firstHeld, count)
	}
	if err := transport.Close(); !errors.Is(err, native.ErrTransportClosePending) {
		t.Fatalf("first put should remain in flight: %v", err)
	}
	close(fault.release)
	released = true
	select {
	case <-putDone:
	case <-time.After(3 * time.Second):
		t.Fatal("first put did not retire")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := transport.CloseContext(ctx); err != nil {
		t.Fatalf("transport close: %v", err)
	}
}

func TestTransportDuplicateDiscardObservesFirstClose(t *testing.T) {
	fault := &transportSuccessBarrier{entered: make(chan struct{}), release: make(chan struct{})}
	transport, pooled := newTransportClosePair(t, func(raw net.Conn) net.Conn { fault.Conn = raw; return fault })
	transport.slots = make(chan struct{}, 1)
	first := make(chan struct{})
	go func() { defer close(first); transport.discard(pooled) }()
	select {
	case <-fault.entered:
	case <-time.After(time.Second):
		t.Fatal("original close not entered")
	}
	if _, err := transport.acquire(context.Background()); !errors.Is(err, ErrBounds) {
		t.Fatalf("pending original allowed another dial: %v", err)
	}
	second := make(chan struct{})
	go func() { defer close(second); transport.discard(pooled) }()
	select {
	case <-second:
	case <-time.After(time.Second):
		t.Fatal("duplicate discard waited or repeated close")
	}
	if err := transport.Close(); !errors.Is(err, native.ErrTransportClosePending) {
		t.Fatalf("in-flight discard: %v", err)
	}
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if err := transport.CloseContext(cancelled); !errors.Is(err, context.Canceled) || !errors.Is(err, native.ErrTransportClosePending) {
		t.Fatalf("cancelled observer: %v", err)
	}
	observers := make(chan error, 2)
	for i := 0; i < 2; i++ {
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
			defer cancel()
			observers <- transport.CloseContext(ctx)
		}()
	}
	close(fault.release)
	select {
	case <-first:
	case <-time.After(time.Second):
		t.Fatal("original close did not return")
	}
	for i := 0; i < 2; i++ {
		if err := <-observers; err != nil {
			t.Fatalf("observer %d: %v", i, err)
		}
	}
	if err := awaitTransportClose(t, transport); err != nil || fault.calls.Load() != 1 {
		t.Fatalf("completed close: %v calls=%d", err, fault.calls.Load())
	}
}

type transportSuccessBarrier struct {
	net.Conn
	entered, release chan struct{}
	calls            atomic.Int32
}

func (c *transportSuccessBarrier) SyscallConn() (syscall.RawConn, error) {
	return c.Conn.(syscall.Conn).SyscallConn()
}

func (c *transportSuccessBarrier) Close() error {
	c.calls.Add(1)
	close(c.entered)
	<-c.release
	return c.Conn.Close()
}

func awaitTransportClose(t *testing.T, transport *Transport) error {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for {
		err := transport.Close()
		if !errors.Is(err, native.ErrTransportClosePending) {
			return err
		}
		if time.Now().After(deadline) {
			t.Fatalf("transport close remained pending: %v", err)
		}
		time.Sleep(time.Millisecond)
	}
}

func TestTransportCloseReportsInflightAcquire(t *testing.T) {
	f := newTLSFixture(t)
	ctxTLS, err := native.NewContext(f.config(false))
	if err != nil {
		t.Fatal(err)
	}
	gate, err := NewGate(f.policy(false))
	if err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	accepted := make(chan net.Conn, 1)
	go func() {
		c, e := listener.Accept()
		if e == nil {
			accepted <- c
		}
	}()
	transport := &Transport{tls: ctxTLS, gate: gate, address: listener.Addr().String(), slots: make(chan struct{}, 1), all: make(map[*native.Conn]bool)}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { _, err := transport.acquire(ctx); done <- err }()
	var peer net.Conn
	select {
	case peer = <-accepted:
	case <-time.After(3 * time.Second):
		t.Fatal("original TCP dial did not arrive")
	}
	defer peer.Close()
	if _, err := transport.acquire(context.Background()); !errors.Is(err, ErrBounds) {
		t.Fatalf("concurrent one-slot dial: %v", err)
	}
	if err := transport.Close(); !errors.Is(err, native.ErrTransportClosePending) {
		t.Fatalf("in-flight acquisition: %v", err)
	}
	cancel()
	_ = peer.Close()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("interrupted acquisition succeeded")
		}
	case <-time.After(3 * time.Second):
		t.Fatal("acquisition did not retire")
	}
	if err := awaitTransportClose(t, transport); err != nil {
		t.Fatalf("completed original acquisition: %v", err)
	}
}

func TestTransportSingleSlotAndOversizeResponse(t *testing.T) {
	f := newTLSFixture(t)
	server := startHTTP(t, f)
	gate, err := NewGate(f.policy(false))
	if err != nil {
		t.Fatal(err)
	}
	transport, err := NewTransport(HTTPClientConfig{TLS: f.config(false), Gate: gate, EdgeID: "pay-adapter", Address: server.address, Origin: "https://adapter.ynx.test", MaxConnections: 1})
	if err != nil {
		t.Fatal(err)
	}
	client := &http.Client{Transport: transport, Timeout: 3 * time.Second}
	readHTTP(t, client, "/settlement")
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := transport.CloseContext(ctx); err != nil {
		t.Fatalf("one-slot normal close: %v", err)
	}

	gate2, err := NewGate(f.policy(false))
	if err != nil {
		t.Fatal(err)
	}
	bounded, err := NewTransport(HTTPClientConfig{TLS: f.config(false), Gate: gate2, EdgeID: "pay-adapter", Address: server.address, Origin: "https://adapter.ynx.test", MaxConnections: 1, MaxResponseBytes: 5})
	if err != nil {
		t.Fatal(err)
	}
	boundedClient := &http.Client{Transport: bounded, Timeout: 3 * time.Second}
	response, err := boundedClient.Get("https://adapter.ynx.test/settlement")
	if response != nil || !errors.Is(err, ErrBounds) {
		t.Fatalf("oversize response: response=%v err=%v", response, err)
	}
	bounded.mu.Lock()
	remaining := len(bounded.all)
	bounded.mu.Unlock()
	if remaining != 0 {
		t.Fatalf("oversize original not retired: %d", remaining)
	}
	if err := bounded.CloseContext(ctx); err != nil {
		t.Fatalf("oversize shutdown: %v", err)
	}
}

func TestTransportClosePreservesOriginalConnectionError(t *testing.T) {
	f := newTLSFixture(t)
	serverTLS, err := native.NewContext(f.config(true))
	if err != nil {
		t.Fatal(err)
	}
	defer serverTLS.Close()
	clientTLS, err := native.NewContext(f.config(false))
	if err != nil {
		t.Fatal(err)
	}
	gate, err := NewGate(f.policy(false))
	if err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	type serverResult struct {
		conn *native.Conn
		err  error
	}
	server := make(chan serverResult, 1)
	go func() {
		raw, e := listener.Accept()
		if e != nil {
			server <- serverResult{err: e}
			return
		}
		conn, e := serverTLS.Server(ctx, raw)
		server <- serverResult{conn, e}
	}()
	raw, err := net.DialTimeout("tcp", listener.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	fault := &httpPublicFaultConn{Conn: raw, entered: make(chan struct{}), release: make(chan struct{})}
	owner, err := native.OwnTransport(fault)
	if err != nil {
		t.Fatal(err)
	}
	conn, err := clientTLS.Client(ctx, owner)
	if err != nil {
		t.Fatal(err)
	}
	peer := <-server
	if peer.err != nil {
		t.Fatal(peer.err)
	}
	defer peer.conn.Close()
	transport := &Transport{tls: clientTLS, gate: gate, all: map[*native.Conn]bool{conn: true}}
	if err := transport.Close(); !errors.Is(err, native.ErrTransportClosePending) {
		t.Fatalf("in-flight original close: %v", err)
	}
	select {
	case <-fault.entered:
	case <-time.After(time.Second):
		t.Fatal("original close not called")
	}
	if err := transport.Close(); !errors.Is(err, native.ErrTransportClosePending) {
		t.Fatalf("blocked close: %v", err)
	}
	close(fault.release)
	err = awaitTransportClose(t, transport)
	if !errors.Is(err, errHTTPPublicClose) || !errors.Is(err, native.ErrTransportCloseUnknown) || fault.calls.Load() != 1 {
		t.Fatalf("first close lost: %v calls=%d", err, fault.calls.Load())
	}
	if err := transport.Close(); !errors.Is(err, errHTTPPublicClose) || fault.calls.Load() != 1 {
		t.Fatalf("repeated close changed first result: %v calls=%d", err, fault.calls.Load())
	}
	closingTransportCustody.Lock()
	_, held := closingTransportCustody.live[transport]
	closingTransportCustody.Unlock()
	if !held {
		t.Fatal("unknown close lost transport custody")
	}
}

func TestTransportCloseObservesOriginalInFlightClose(t *testing.T) {
	f := newTLSFixture(t)
	serverTLS, err := native.NewContext(f.config(true))
	if err != nil {
		t.Fatal(err)
	}
	defer serverTLS.Close()
	clientTLS, err := native.NewContext(f.config(false))
	if err != nil {
		t.Fatal(err)
	}
	gate, err := NewGate(f.policy(false))
	if err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	type result struct {
		conn *native.Conn
		err  error
	}
	server := make(chan result, 1)
	go func() {
		raw, e := listener.Accept()
		if e != nil {
			server <- result{err: e}
			return
		}
		conn, e := serverTLS.Server(ctx, raw)
		server <- result{conn, e}
	}()
	raw, err := net.DialTimeout("tcp", listener.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	fault := &transportSuccessBarrier{Conn: raw, entered: make(chan struct{}), release: make(chan struct{})}
	owner, err := native.OwnTransport(fault)
	if err != nil {
		t.Fatal(err)
	}
	conn, err := clientTLS.Client(ctx, owner)
	if err != nil {
		t.Fatal(err)
	}
	peer := <-server
	if peer.err != nil {
		t.Fatal(peer.err)
	}
	defer peer.conn.Close()
	first := make(chan error, 1)
	go func() { first <- owner.Close() }()
	select {
	case <-fault.entered:
	case <-time.After(time.Second):
		t.Fatal("original close not entered")
	}
	transport := &Transport{tls: clientTLS, gate: gate, all: map[*native.Conn]bool{conn: true}}
	if err := transport.Close(); !errors.Is(err, native.ErrTransportClosePending) {
		t.Fatalf("original close pending: %v", err)
	}
	close(fault.release)
	if err := <-first; err != nil {
		t.Fatal(err)
	}
	if err := awaitTransportClose(t, transport); err != nil {
		t.Fatalf("confirmed original close: %v", err)
	}
	if fault.calls.Load() != 1 || !conn.CloseStatus().NativeReleased {
		t.Fatalf("native release or close count: calls=%d status=%+v", fault.calls.Load(), conn.CloseStatus())
	}
}
