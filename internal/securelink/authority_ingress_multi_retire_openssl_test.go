//go:build (linux || darwin) && securelink_openssl && cgo

package securelink

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

type authorityMultiCloseBarrier struct {
	entered chan int64
	release chan struct{}
	next    atomic.Int64
}
type authorityMultiListener struct {
	net.Listener
	barrier *authorityMultiCloseBarrier
}
type authorityMultiConn struct {
	net.Conn
	barrier *authorityMultiCloseBarrier
	id      int64
}

func (l authorityMultiListener) Accept() (net.Conn, error) {
	c, e := l.Listener.Accept()
	if e != nil {
		return nil, e
	}
	return &authorityMultiConn{Conn: c, barrier: l.barrier, id: l.barrier.next.Add(1)}, nil
}
func (c *authorityMultiConn) SyscallConn() (syscall.RawConn, error) {
	return c.Conn.(syscall.Conn).SyscallConn()
}
func (c *authorityMultiConn) Close() error {
	c.barrier.entered <- c.id
	<-c.barrier.release
	return c.Conn.Close()
}

// Both original handlers and sockets are real. Each raw Close blocks until
// released, so the second entry cannot be inferred from a worker launch.
func TestAuthorityRetireSelectsBothOriginalTLSClosesWhenFirstBlocks(t *testing.T) {
	f := newTLSFixture(t)
	ready, release := make(chan struct{}, 2), make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	defer unblock()
	backend := authorityBackend(t, func(data, control *net.UnixConn, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		ready <- struct{}{}
		<-release
	})
	route := authorityTestRoute()
	route.Timeout = 8 * time.Second
	i, err := NewAuthorityIPCIngress(AuthorityIPCIngressConfig{Service: "auth-node", SocketPath: backend.path, PeerUID: localTestUID(t), PeerPID: os.Getpid(), Routes: []AuthorityIngressRoute{route}})
	if err != nil {
		t.Fatal(err)
	}
	gate, err := NewGate(f.policy(true))
	if err != nil {
		t.Fatal(err)
	}
	server, err := NewHTTPServer(HTTPServerConfig{TLS: f.config(true), Gate: gate, EdgeID: "pay-adapter", Handler: i})
	if err != nil {
		t.Fatal(err)
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	b := &authorityMultiCloseBarrier{entered: make(chan int64, 4), release: make(chan struct{})}
	var releaseOnce sync.Once
	releaseClose := func() { releaseOnce.Do(func() { close(b.release) }) }
	serveDone := make(chan error, 1)
	go func() { serveDone <- server.Serve(authorityMultiListener{Listener: l, barrier: b}) }()
	defer func() { unblock(); releaseClose(); _ = i.Retire(); _ = server.Close(); <-serveDone }()
	for n := 0; n < 2; n++ {
		c := dialNative(t, f, l.Addr().String())
		go func() { _ = authorityCaptureResponse(c, []byte("original")) }()
	}
	for n := 0; n < 2; n++ {
		select {
		case <-ready:
		case <-time.After(4 * time.Second):
			t.Fatal("two original POSTs not consumed")
		}
	}
	retired := make(chan error, 1)
	go func() { retired <- i.Retire() }()
	var first int64
	select {
	case first = <-b.entered:
	case <-time.After(3 * time.Second):
		t.Fatal("first TLS close not selected")
	}
	select {
	case second := <-b.entered:
		if first == second {
			t.Fatalf("same original selected twice: %d", first)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("second original TLS close not selected while first blocked")
	}
	releaseClose()
	select {
	case err := <-retired:
		if !errors.Is(err, errAuthorityControlPairUnknown) {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("retire did not return")
	}
	unblock()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := i.Join(ctx); !errors.Is(err, errAuthorityControlPairUnknown) {
		t.Fatalf("unresolved originals lost UNKNOWN: %v", err)
	}
}
