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
	"testing"
	"time"
)

// The original backend consumed the POST and remains unresolved. A local
// refusal does not constitute a backend receipt or resolve that outcome.
func TestAuthorityIngressRetireLocalRefusalWithUnknownOriginalPost(t *testing.T) {
	f := newTLSFixture(t)
	ready, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	defer unblock()
	backend := authorityBackend(t, func(data, control *net.UnixConn, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		close(ready)
		<-release
	})
	route := authorityTestRoute()
	route.Timeout = 8 * time.Second
	ingress, err := NewAuthorityIPCIngress(AuthorityIPCIngressConfig{Service: "auth-node", SocketPath: backend.path, PeerUID: localTestUID(t), PeerPID: os.Getpid(), Routes: []AuthorityIngressRoute{route}})
	if err != nil {
		t.Fatal(err)
	}
	gate, err := NewGate(f.policy(true))
	if err != nil {
		t.Fatal(err)
	}
	server, err := NewHTTPServer(HTTPServerConfig{TLS: f.config(true), Gate: gate, EdgeID: "pay-adapter", Handler: ingress})
	if err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	barrier := &authorityCloseBarrier{entered: make(chan struct{}), release: make(chan struct{})}
	serveDone := make(chan error, 1)
	go func() { serveDone <- server.Serve(authorityBarrierListener{Listener: listener, barrier: barrier}) }()
	defer func() { unblock(); barrier.unblock(); _ = ingress.Retire(); _ = server.Close(); <-serveDone }()
	conn := dialNative(t, f, listener.Addr().String())
	responses := make(chan authorityResponseResult, 1)
	go func() { responses <- authorityCaptureResponse(conn, []byte("original")) }()
	select {
	case <-ready:
	case <-time.After(4 * time.Second):
		t.Fatal("original POST not consumed")
	}
	barrier.armed.Store(true)
	retired := make(chan error, 1)
	go func() { retired <- ingress.Retire() }()
	select {
	case <-barrier.entered:
	case <-time.After(3 * time.Second):
		t.Fatal("original TLS close did not enter")
	}
	select {
	case out := <-responses:
		if out.err != nil || out.bodyErr != nil || out.status != http.StatusBadGateway || out.body != "invalid authority response\n" {
			t.Fatalf("local refusal not observed while physical close held: %+v", out)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("local refusal not observed while physical close held")
	}
	barrier.unblock()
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
	if err := ingress.Join(ctx); !errors.Is(err, errAuthorityControlPairUnknown) {
		t.Fatalf("original unresolved POST lost UNKNOWN: %v", err)
	}
}
