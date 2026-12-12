//go:build (linux || darwin) && securelink_openssl && cgo

package securelink

import (
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"sync"
	"testing"
	"time"
)

// The receiver checks for POST bytes; it does not query a control peer that
// the concurrent retirement is allowed to have already closed.
func authorityNoPostBackend(t *testing.T) string {
	t.Helper()
	path, listener := localTestSocket(t)
	done := make(chan struct{})
	go func() {
		defer close(done)
		conn, err := listener.Accept()
		if err != nil {
			return
		}
		u := conn.(*net.UnixConn)
		defer u.Close()
		_ = u.SetDeadline(time.Now().Add(5 * time.Second))
		control, err := authorityReceiveControl(u)
		if err != nil {
			return
		}
		defer control.Close()
		var payload [1]byte
		if n, _ := u.Read(payload[:]); n != 0 {
			t.Error("original POST unexpectedly reached backend")
		}
	}()
	t.Cleanup(func() { _ = listener.Close(); <-done })
	return path
}

// The original SCM transfer happened, but POST selection has not. Repeated
// Retire must retain the same native close debt after the handler returns.
func TestAuthorityRepeatRetireKeepsOriginalPendingTLSClose(t *testing.T) {
	f := newTLSFixture(t)
	path := authorityNoPostBackend(t)
	route := authorityTestRoute()
	route.Timeout = 8 * time.Second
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
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	b := &authorityCloseBarrier{entered: make(chan struct{}), release: make(chan struct{})}
	serveDone := make(chan error, 1)
	go func() { serveDone <- server.Serve(authorityBarrierListener{Listener: l, barrier: b}) }()
	entered, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	defer func() { unblock(); b.unblock(); _ = i.Retire(); _ = server.Close(); <-serveDone }()
	c := dialNative(t, f, l.Addr().String())
	defer c.Close()
	if _, err = fmt.Fprint(c, "POST /settle HTTP/1.1\r\nHost: adapter.ynx.test\r\nContent-Type: application/json\r\nContent-Length: 8\r\n\r\no"); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(4 * time.Second)
	var s *authorityIngressRequest
	for s == nil {
		i.mu.Lock()
		for current := range i.active {
			s = current
			break
		}
		if s != nil {
			s.afterSCM = func() { close(entered); <-release }
		}
		i.mu.Unlock()
		if s == nil {
			if time.Now().After(deadline) {
				t.Fatal("original request not registered")
			}
			time.Sleep(time.Millisecond)
		}
	}
	if _, err = fmt.Fprint(c, "riginal"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-entered:
	case <-time.After(4 * time.Second):
		t.Fatal("original SCM seam not reached")
	}
	b.armed.Store(true)
	first := make(chan error, 1)
	go func() { first <- i.Retire() }()
	select {
	case <-b.entered:
	case <-time.After(3 * time.Second):
		t.Fatal("original TLS close not entered")
	}
	unblock()
	select {
	case <-handlerDone:
	case <-time.After(2 * time.Second):
		t.Fatal("original handler did not return")
	}
	i.mu.Lock()
	deadline = i.retireDeadline
	i.mu.Unlock()
	if !time.Now().Before(deadline) {
		t.Fatal("controlled repeat began after original deadline")
	}
	select {
	case err := <-first:
		t.Fatalf("first Retire already returned: %v", err)
	default:
	}
	if err = i.Retire(); !errors.Is(err, errAuthorityControlPairUnknown) {
		t.Fatalf("repeat Retire lost pending original: %v", err)
	}
	b.unblock()
	select {
	case <-first:
	case <-time.After(3 * time.Second):
		t.Fatal("first Retire did not return")
	}
}

// Hold the actual shared custody lock only after the original raw close was
// selected. A transport close result is not the retirement worker's return.
func TestAuthorityRetireWaitsForOriginalTLSCustodyCleanup(t *testing.T) {
	f := newTLSFixture(t)
	path := authorityNoPostBackend(t)
	route := authorityTestRoute()
	route.Timeout = 8 * time.Second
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
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	b := &authorityCloseBarrier{entered: make(chan struct{}), release: make(chan struct{})}
	serveDone := make(chan error, 1)
	go func() { serveDone <- server.Serve(authorityBarrierListener{Listener: l, barrier: b}) }()
	entered, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	defer func() { unblock(); b.unblock(); _ = i.Retire(); _ = server.Close(); <-serveDone }()
	c := dialNative(t, f, l.Addr().String())
	defer c.Close()
	if _, err = fmt.Fprint(c, "POST /settle HTTP/1.1\r\nHost: adapter.ynx.test\r\nContent-Type: application/json\r\nContent-Length: 8\r\n\r\no"); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(4 * time.Second)
	var s *authorityIngressRequest
	for s == nil {
		i.mu.Lock()
		for current := range i.active {
			s = current
			break
		}
		if s != nil {
			s.afterSCM = func() { close(entered); <-release }
		}
		i.mu.Unlock()
		if s == nil {
			if time.Now().After(deadline) {
				t.Fatal("original request not registered")
			}
			time.Sleep(time.Millisecond)
		}
	}
	if _, err = fmt.Fprint(c, "riginal"); err != nil {
		t.Fatal(err)
	}
	select {
	case <-entered:
	case <-time.After(4 * time.Second):
		t.Fatal("original SCM seam not reached")
	}
	b.armed.Store(true)
	retired := make(chan error, 1)
	go func() { retired <- i.Retire() }()
	select {
	case <-b.entered:
	case <-time.After(3 * time.Second):
		t.Fatal("original TLS close not entered")
	}
	unblock()
	select {
	case <-handlerDone:
	case <-time.After(2 * time.Second):
		t.Fatal("original handler did not return")
	}
	i.mu.Lock()
	deadline = i.retireDeadline
	i.mu.Unlock()
	if !time.Now().Before(deadline) {
		t.Fatal("custody barrier installed after shared deadline")
	}
	authorityRetireTLSCustody.Lock()
	locked := true
	defer func() {
		if locked {
			authorityRetireTLSCustody.Unlock()
		}
	}()
	b.unblock()
	for {
		status := s.tls.CloseStatus()
		if status.Transport.Confirmed && status.NativeReleased {
			break
		}
		if !time.Now().Before(deadline) {
			t.Fatal("original TLS did not complete before shared deadline")
		}
		time.Sleep(time.Millisecond)
	}
	select {
	case err = <-retired:
		if err == nil {
			t.Fatal("Retire returned nil before original custody cleanup")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Retire did not report bounded UNKNOWN")
	}
	authorityRetireTLSCustody.Unlock()
	locked = false
}
