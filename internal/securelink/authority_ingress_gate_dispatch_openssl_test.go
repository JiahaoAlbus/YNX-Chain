//go:build (linux || darwin) && securelink_openssl && cgo

package securelink

import (
	"bufio"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"runtime"
	"sync"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// Pause an actual request at its own selection seam after its body has been
// registered. The original backend receives only bytes really sent on its
// Unix connection; the seam supplies neither identity nor authority.
func TestAuthorityIngressOriginalGateRevocationBeforeSCMAndPost(t *testing.T) {
	const afterSCMTest authorityDispatchKind = 5    // test selector, not a production dispatch kind
	const changedHostTest authorityDispatchKind = 6 // request-identity negative control
	for _, target := range []authorityDispatchKind{authorityDispatchSCM, authorityDispatchBackend, afterSCMTest, changedHostTest} {
		t.Run(fmt.Sprint(target), func(t *testing.T) {
			f := newTLSFixture(t)
			path, listener := localTestSocket(t)
			backendResult := make(chan error, 1)
			go func() {
				conn, err := listener.Accept()
				if err != nil {
					backendResult <- err
					return
				}
				u := conn.(*net.UnixConn)
				defer u.Close()
				_ = u.SetDeadline(time.Now().Add(5 * time.Second))
				if target == authorityDispatchSCM {
					var payload [1]byte
					oob := make([]byte, unix.CmsgSpace(4))
					n, on, _, _, _ := u.ReadMsgUnix(payload[:], oob)
					if on != 0 {
						messages, _ := unix.ParseSocketControlMessage(oob[:on])
						for _, message := range messages {
							fds, _ := unix.ParseUnixRights(&message)
							for _, fd := range fds {
								_ = unix.Close(fd)
							}
						}
					}
					if n != 0 || on != 0 {
						backendResult <- fmt.Errorf("original SCM bytes after revocation: data=%d control=%d", n, on)
						return
					}
					backendResult <- nil
					return
				}
				control, err := authorityReceiveControl(u)
				if err != nil {
					backendResult <- fmt.Errorf("original pre-revoke SCM: %w", err)
					return
				}
				defer control.Close()
				var first [1]byte
				n, _ := u.Read(first[:])
				if n != 0 {
					backendResult <- fmt.Errorf("original POST bytes after revocation")
					return
				}
				backendResult <- nil
			}()
			defer listener.Close()
			route := authorityTestRoute()
			route.Timeout = 8 * time.Second
			ingress, err := NewAuthorityIPCIngress(AuthorityIPCIngressConfig{Service: "auth-node", SocketPath: path, PeerUID: localTestUID(t), PeerPID: os.Getpid(), Routes: []AuthorityIngressRoute{route}})
			if err != nil {
				t.Fatal(err)
			}
			gate, err := NewGate(f.policy(true))
			if err != nil {
				t.Fatal(err)
			}
			handlerDone := make(chan struct{})
			handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { defer close(handlerDone); ingress.ServeHTTP(w, r) })
			server, err := NewHTTPServer(HTTPServerConfig{TLS: f.config(true), Gate: gate, EdgeID: "pay-adapter", Handler: handler})
			if err != nil {
				t.Fatal(err)
			}
			public, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			barrier := &authorityCloseBarrier{entered: make(chan struct{}), release: make(chan struct{})}
			serveDone := make(chan error, 1)
			go func() { serveDone <- server.Serve(authorityBarrierListener{Listener: public, barrier: barrier}) }()
			entered, release := make(chan struct{}), make(chan struct{})
			var entryOnce, releaseOnce sync.Once
			unblock := func() { releaseOnce.Do(func() { close(release) }) }
			defer func() { unblock(); barrier.unblock(); _ = ingress.Retire(); _ = server.Close(); <-serveDone }()
			conn := dialNative(t, f, public.Addr().String())
			defer conn.Close()
			_, err = fmt.Fprint(conn, "POST /settle HTTP/1.1\r\nHost: adapter.ynx.test\r\nContent-Type: application/json\r\nContent-Length: 8\r\n\r\no")
			if err != nil {
				t.Fatal(err)
			}
			deadline := time.Now().Add(4 * time.Second)
			var request *authorityIngressRequest
			for request == nil {
				ingress.mu.Lock()
				for s := range ingress.active {
					request = s
					break
				}
				if request != nil {
					pause := func() { entryOnce.Do(func() { close(entered) }); <-release }
					if target == afterSCMTest || target == changedHostTest {
						request.afterSCM = pause
					}
					request.beforeDispatch = func(kind authorityDispatchKind) {
						if kind == target {
							pause()
						}
					}
				}
				ingress.mu.Unlock()
				if request == nil {
					if time.Now().After(deadline) {
						t.Fatal("request not registered")
					}
					time.Sleep(time.Millisecond)
				}
			}
			if _, err = fmt.Fprint(conn, "riginal"); err != nil {
				t.Fatal(err)
			}
			select {
			case <-entered:
			case <-time.After(4 * time.Second):
				t.Fatal("original handler did not reach selected seam")
			}
			if target == changedHostTest {
				// Deliberate request-identity mutation: no Gate revocation or TLS
				// close is selected, so a bare return cannot hide behind either.
				request.request.Host = "changed.invalid"
				unblock()
				select {
				case <-handlerDone:
				case <-time.After(3 * time.Second):
					t.Fatal("original handler did not return")
				}
				select {
				case e := <-backendResult:
					if e != nil {
						t.Fatal(e)
					}
				case <-time.After(4 * time.Second):
					t.Fatal("backend did not retire")
				}
				_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
				resp, e := http.ReadResponse(bufio.NewReader(conn), nil)
				if e == nil {
					defer resp.Body.Close()
					if resp.StatusCode < 400 {
						t.Fatalf("changed identity became HTTP %d", resp.StatusCode)
					}
				} else if nerr, ok := e.(net.Error); ok && nerr.Timeout() {
					t.Fatalf("client outcome not observed: %v", e)
				}
				return
			}
			barrier.armed.Store(true)
			revoked := make(chan error, 1)
			go func() { _, e := gate.RevokeService("pay.ynx.test", 1); revoked <- e }()
			select {
			case <-barrier.entered:
			case <-time.After(4 * time.Second):
				t.Fatal("Gate physical close not entered")
			}
			unblock()
			reader := bufio.NewReader(conn)
			if target == afterSCMTest {
				select {
				case <-handlerDone:
				case <-time.After(3 * time.Second):
					t.Fatal("original handler did not return with raw close held")
				}
				_ = conn.SetReadDeadline(time.Now().Add(300 * time.Millisecond))
				if _, peekErr := reader.Peek(1); peekErr == nil {
					resp, readErr := http.ReadResponse(reader, nil)
					if readErr != nil {
						t.Fatalf("original response bytes incomplete: %v", readErr)
					}
					_ = resp.Body.Close()
					if resp.StatusCode < 400 {
						t.Fatalf("revoked request became HTTP %d while close held", resp.StatusCode)
					}
				} else {
					t.Logf("no response before releasing raw close; implicit HTTP 200 is not independently observable in this interleaving: %v", peekErr)
				}
			}
			barrier.unblock()
			select {
			case e := <-revoked:
				if e != nil {
					t.Fatal(e)
				}
			case <-time.After(4 * time.Second):
				t.Fatal("Gate revoke did not return")
			}
			select {
			case e := <-backendResult:
				if e != nil {
					t.Fatal(e)
				}
			case <-time.After(6 * time.Second):
				t.Fatal("original backend did not return")
			}
			_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
			resp, e := http.ReadResponse(reader, nil)
			if e == nil {
				defer resp.Body.Close()
				if resp.StatusCode < 400 {
					t.Fatalf("revoked request became HTTP %d", resp.StatusCode)
				}
			}
		})
	}
}

func TestAuthorityAfterSCMTestSeamFailureRetainsUnknown(t *testing.T) {
	for _, mode := range []string{"panic", "goexit"} {
		t.Run(mode, func(t *testing.T) {
			i, s := newAuthorityDispatchFixture()
			cause := errors.New("PUBLIC original seam failure")
			s.afterSCM = func() {
				if mode == "panic" {
					panic(cause)
				}
				runtime.Goexit()
			}
			done := make(chan any, 1)
			go func() { defer func() { done <- recover() }(); s.callAfterSCM() }()
			select {
			case got := <-done:
				if mode == "panic" && got != cause {
					t.Fatalf("original panic changed: %v", got)
				}
			case <-time.After(time.Second):
				t.Fatal("seam did not retire")
			}
			i.mu.Lock()
			first := i.pairFirst
			i.mu.Unlock()
			if !s.pairUnknown.Load() || !errors.Is(first, errAuthorityControlPairUnknown) || (mode == "panic" && !errors.Is(first, cause)) {
				t.Fatalf("missing original UNKNOWN: %v", first)
			}
		})
	}
}

// A state-model control for error ordering only; it is not a real Gate or
// backend and cannot establish product-path authorization or delivery.
func TestAuthorityDispatchRetireKeepsLaterFailureSecondary(t *testing.T) {
	i, s := newAuthorityDispatchFixture()
	selected, release := make(chan struct{}), make(chan struct{})
	late := errors.New("PUBLIC later original callback failure")
	done := make(chan error, 1)
	go func() {
		done <- modelAuthorityDispatch(s, authorityDispatchControl, func() error { close(selected); <-release; return late })
	}()
	<-selected
	if err := i.Retire(); !errors.Is(err, errAuthorityControlPairUnknown) {
		t.Fatal(err)
	}
	i.mu.Lock()
	first := i.pairFirst
	i.mu.Unlock()
	if !errors.Is(first, errAuthorityControlPairUnknown) {
		t.Fatalf("missing crossing UNKNOWN: %v", first)
	}
	close(release)
	if err := <-done; !errors.Is(err, late) {
		t.Fatalf("callback error lost: %v", err)
	}
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.pairFirst != first || len(s.dispatchSecondary) != 1 || !errors.Is(s.dispatchSecondary[0], late) {
		t.Fatalf("first/secondary mismatch: %v %#v", i.pairFirst, s.dispatchSecondary)
	}
}
