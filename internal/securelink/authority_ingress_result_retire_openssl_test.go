//go:build (linux || darwin) && securelink_openssl && cgo

package securelink

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"sync"
	"testing"
	"time"
)

// This is the original mTLS -> Unix/SCM handler path. The backend consumes
// the original POST but deliberately gives no original HTTP result until the
// test releases it. The active-count observation does not represent a receipt.
func TestAuthorityIngressRetirePreservesUnansweredOriginalPost(t *testing.T) {
	for _, mode := range []string{"unanswered", "answered", "backend-eof", "truncated-body"} {
		t.Run(mode, func(t *testing.T) {
			f := newTLSFixture(t)
			ready, release := make(chan struct{}), make(chan struct{})
			var once sync.Once
			unblock := func() { once.Do(func() { close(release) }) }
			defer unblock()
			backend := authorityBackend(t, func(data, control *net.UnixConn, r *http.Request) {
				_, _ = io.Copy(io.Discard, r.Body)
				close(ready)
				<-release
				if mode == "answered" {
					_, _ = fmt.Fprint(data, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}")
				} else if mode == "truncated-body" {
					_, _ = fmt.Fprint(data, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{")
				}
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
			serveDone := make(chan error, 1)
			go func() { serveDone <- server.Serve(listener) }()
			defer func() { unblock(); _ = ingress.Retire(); _ = server.Close(); <-serveDone }()
			conn := dialNative(t, f, listener.Addr().String())
			responses := make(chan authorityResponseResult, 1)
			go func() { responses <- authorityCaptureResponse(conn, []byte("original")) }()
			select {
			case <-ready:
			case <-time.After(4 * time.Second):
				t.Fatal("original backend did not consume POST")
			}
			if mode == "unanswered" {
				deadline := time.Now().Add(2 * time.Second)
				for {
					ingress.mu.Lock()
					count := len(ingress.active)
					inflight := -1
					for s := range ingress.active {
						inflight = s.dispatchInFlight
					}
					ingress.mu.Unlock()
					if count == 1 && inflight == 0 {
						break
					}
					if time.Now().After(deadline) {
						t.Fatalf("original req.Write completion not observed: active=%d inflight=%d", count, inflight)
					}
					time.Sleep(time.Millisecond)
				}
			} else {
				unblock()
				select {
				case out := <-responses:
					if mode == "answered" && (out.err != nil || out.bodyErr != nil || out.status != http.StatusOK || out.body != "{\"ok\":true}") {
						t.Fatalf("original complete response: %+v", out)
					}
					if mode != "answered" && out.err == nil && out.status < 400 {
						t.Fatalf("incomplete original response became success: %+v", out)
					}
				case <-time.After(4 * time.Second):
					t.Fatal("original response not received")
				}
			}
			if err := ingress.Retire(); (mode == "answered" && err != nil) || (mode != "answered" && !errors.Is(err, errAuthorityControlPairUnknown)) {
				t.Fatalf("retire original outcome: %v", err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			joinErr := ingress.Join(ctx)
			if mode != "answered" {
				if !errors.Is(joinErr, errAuthorityControlPairUnknown) {
					t.Fatalf("unanswered original POST lost UNKNOWN: %v", joinErr)
				}
				if mode == "unanswered" {
					unblock()
					select {
					case out := <-responses:
						if out.err == nil && out.status < 400 {
							t.Fatalf("unanswered original became success: %+v", out)
						}
					case <-time.After(4 * time.Second):
						t.Fatal("client did not retire")
					}
				}
			} else if joinErr != nil {
				t.Fatalf("complete original response: %v", joinErr)
			}
		})
	}
}
