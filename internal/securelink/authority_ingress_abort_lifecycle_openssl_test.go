//go:build (linux || darwin) && securelink_openssl && cgo

package securelink

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

// The injected barrier precedes real raw Close; it is not a kernel failure.
type authorityAbortCloseListener struct {
	net.Listener
	entered, release chan struct{}
	calls            atomic.Int32
	once             sync.Once
}

func (l *authorityAbortCloseListener) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	return &authorityAbortCloseConn{Conn: c, owner: l}, nil
}

type authorityAbortCloseConn struct {
	net.Conn
	owner *authorityAbortCloseListener
}

func (c *authorityAbortCloseConn) SyscallConn() (syscall.RawConn, error) {
	return c.Conn.(syscall.Conn).SyscallConn()
}
func (c *authorityAbortCloseConn) Close() error {
	c.owner.calls.Add(1)
	c.owner.once.Do(func() { close(c.owner.entered) })
	<-c.owner.release
	return c.Conn.Close()
}

func TestAuthorityAbortCallbackRetainedUntilOriginalTLSCloseReturns(t *testing.T) {
	f := newTLSFixture(t)
	path := authorityNoPostBackend(t)
	route := authorityTestRoute()
	route.Timeout = 2 * time.Second
	i, err := NewAuthorityIPCIngress(AuthorityIPCIngressConfig{Service: "auth-node", SocketPath: path, PeerUID: localTestUID(t), PeerPID: os.Getpid(), Routes: []AuthorityIngressRoute{route}})
	if err != nil {
		t.Fatal(err)
	}
	gate, err := NewGate(f.policy(true))
	if err != nil {
		t.Fatal(err)
	}
	handlerDone := make(chan struct{})
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { defer close(handlerDone); i.ServeHTTP(w, r) })
	server, err := NewHTTPServer(HTTPServerConfig{TLS: f.config(true), Gate: gate, EdgeID: "pay-adapter", Handler: handler})
	if err != nil {
		t.Fatal(err)
	}
	raw, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	listener := &authorityAbortCloseListener{Listener: raw, entered: make(chan struct{}), release: make(chan struct{})}
	serveDone := make(chan error, 1)
	go func() { serveDone <- server.Serve(listener) }()
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(listener.release) }) }
	entered, resume := make(chan struct{}), make(chan struct{})
	var resumeOnce sync.Once
	resumeHandler := func() { resumeOnce.Do(func() { close(resume) }) }
	defer func() { resumeHandler(); unblock(); _ = i.Retire(); _ = server.Close(); <-serveDone }()
	c := dialNative(t, f, raw.Addr().String())
	defer c.Close()
	if _, err = fmt.Fprint(c, "POST /settle HTTP/1.1\r\nHost: adapter.ynx.test\r\nContent-Type: application/json\r\nContent-Length: 8\r\n\r\no"); err != nil {
		t.Fatal(err)
	}
	limit := time.Now().Add(time.Second)
	var request *authorityIngressRequest
	for request == nil {
		i.mu.Lock()
		for s := range i.active {
			request = s
			break
		}
		if request != nil {
			request.afterSCM = func() { close(entered); <-resume }
		}
		i.mu.Unlock()
		if request == nil {
			if time.Now().After(limit) {
				t.Fatal("request not registered")
			}
			time.Sleep(time.Millisecond)
		}
	}
	if _, err = fmt.Fprint(c, "riginal"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("SCM not reached")
	}
	select {
	case <-listener.entered:
	case <-time.After(4 * time.Second):
		t.Fatal("timed-out request did not select original raw close")
	}
	resumeHandler()
	select {
	case <-handlerDone:
	case <-time.After(2 * time.Second):
		t.Fatal("original handler did not return")
	}
	retireErr := i.Retire()
	joinCtx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	joinErr := i.Join(joinCtx)
	if retireErr == nil && joinErr == nil {
		t.Error("Retire and Join reported completion while original abort close was blocked")
	}
	if got := listener.calls.Load(); got != 1 {
		t.Errorf("original physical close selected %d times", got)
	}
}
