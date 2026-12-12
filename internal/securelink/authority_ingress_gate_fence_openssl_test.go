//go:build (linux || darwin) && securelink_openssl && cgo

package securelink

import (
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"sync"
	"testing"
	"time"
)

// Real handler, real Gate, real TLS and real Unix/SCM. The per-request seam
// only pauses before the production Gate selection; it cannot grant access.
func TestAuthorityIngressOriginalGateRevocationBeforeSelection(t *testing.T) {
	for _, mode := range []string{"control", "deny", "response"} {
		t.Run(mode, func(t *testing.T) {
			f := newTLSFixture(t)
			ready, allow := make(chan struct{}), make(chan struct{})
			var allowOnce sync.Once
			unblock := func() { allowOnce.Do(func() { close(allow) }) }
			defer unblock()
			controlResult := make(chan error, 1)
			backend := authorityBackend(t, func(data, control *net.UnixConn, r *http.Request) {
				_, _ = io.Copy(io.Discard, r.Body)
				close(ready)
				<-allow
				if mode == "response" {
					_, _ = fmt.Fprint(data, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}")
					return
				}
				command := byte('C')
				if mode == "deny" {
					command = 'X'
				}
				if _, err := control.Write([]byte{command}); err != nil {
					controlResult <- nil
					return
				}
				_ = control.SetReadDeadline(time.Now().Add(3 * time.Second))
				var prefix [4]byte
				n, err := io.ReadFull(control, prefix[:])
				if n != 0 {
					controlResult <- fmt.Errorf("control frame after Gate revoke: %d", binary.BigEndian.Uint32(prefix[:]))
					return
				}
				_ = err
				controlResult <- nil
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
				t.Fatal("original backend not ready")
			}
			target := authorityDispatchControl
			if mode == "deny" {
				target = authorityDispatchDeny
			}
			if mode == "response" {
				target = authorityDispatchResponse
			}
			entered, release := make(chan struct{}), make(chan struct{})
			var enteredOnce, releaseOnce sync.Once
			defer releaseOnce.Do(func() { close(release) })
			ingress.mu.Lock()
			var request *authorityIngressRequest
			for s := range ingress.active {
				request = s
				break
			}
			if request != nil {
				request.beforeDispatch = func(kind authorityDispatchKind) {
					if kind == target {
						enteredOnce.Do(func() { close(entered) })
						<-release
					}
				}
			}
			ingress.mu.Unlock()
			if request == nil {
				t.Fatal("original request not active")
			}
			unblock()
			select {
			case <-entered:
			case <-time.After(4 * time.Second):
				t.Fatal("original handler did not reach selection seam")
			}
			barrier.armed.Store(true)
			revoked := make(chan error, 1)
			go func() { _, err := gate.RevokeService("pay.ynx.test", 1); revoked <- err }()
			select {
			case <-barrier.entered:
			case <-time.After(4 * time.Second):
				t.Fatal("original Gate close not entered")
			}
			releaseOnce.Do(func() { close(release) })
			barrier.unblock()
			select {
			case err := <-revoked:
				if err != nil {
					t.Fatal(err)
				}
			case <-time.After(4 * time.Second):
				t.Fatal("Gate revoke did not return")
			}
			if mode != "response" {
				select {
				case err := <-controlResult:
					if err != nil {
						t.Fatal(err)
					}
				case <-time.After(4 * time.Second):
					t.Fatal("control did not retire")
				}
			}
			select {
			case out := <-responses:
				if out.err == nil && out.status < 400 {
					t.Fatalf("revoked original became success: %+v", out)
				}
			case <-time.After(4 * time.Second):
				t.Fatal("original client did not retire")
			}
		})
	}
}
