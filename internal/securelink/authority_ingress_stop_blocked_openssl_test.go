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
	"testing"
	"time"
)

// The original Unix close callback is held before its one physical Close;
// TLS and the application handler remain the real production objects.
func TestAuthorityRetireDoesNotReportNilWhileOriginalControlCloseBlocks(t *testing.T) {
	f := newTLSFixture(t)
	ready, releaseBackend := make(chan struct{}), make(chan struct{})
	var backendOnce sync.Once
	unblockBackend := func() { backendOnce.Do(func() { close(releaseBackend) }) }
	defer unblockBackend()
	backend := authorityBackend(t, func(data, control *net.UnixConn, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		close(ready)
		<-releaseBackend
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
	serveDone := make(chan error, 1)
	go func() { serveDone <- server.Serve(l) }()
	entered, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	defer func() { unblock(); unblockBackend(); _ = i.Retire(); _ = server.Close(); <-serveDone }()
	c := dialNative(t, f, l.Addr().String())
	go func() { _ = authorityCaptureResponse(c, []byte("original")) }()
	select {
	case <-ready:
	case <-time.After(4 * time.Second):
		t.Fatal("original POST not consumed")
	}
	i.mu.Lock()
	var s *authorityIngressRequest
	for current := range i.active {
		s = current
		break
	}
	i.mu.Unlock()
	if s == nil {
		t.Fatal("original request unavailable")
	}
	s.mu.Lock()
	control := s.control
	s.mu.Unlock()
	if control == nil {
		t.Fatal("original control unavailable")
	}
	var calls atomic.Int32
	control.owner.mu.Lock()
	if control.owner.started {
		control.owner.mu.Unlock()
		t.Fatal("original control already selected")
	}
	control.owner.closeFn = func() error { calls.Add(1); close(entered); <-release; return control.original.Close() }
	control.owner.mu.Unlock()
	retired := make(chan error, 1)
	go func() { retired <- i.Retire() }()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("original control close did not enter")
	}
	select {
	case got := <-retired:
		if got == nil {
			t.Fatal("Retire returned nil while original control close blocked")
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Retire did not report bounded UNKNOWN")
	}
	status := s.tls.CloseStatus()
	if !status.Transport.Confirmed || !status.NativeReleased {
		t.Fatalf("TLS not independently confirmed: %+v", status)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if err = i.Join(ctx); !errors.Is(err, errAuthorityControlPairUnknown) {
		t.Fatalf("unresolved control/POST lost UNKNOWN: %v", err)
	}
	unblock()
	unblockBackend()
	if calls.Load() != 1 {
		t.Fatalf("original physical close selected %d times", calls.Load())
	}
}
