package main

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/securelink"
)

func TestConfigRejectsUnknownTrailingAndOversizedInput(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	for _, wire := range []string{`{"mode":"egress","trustedProxyHeader":true}`, `{"mode":"egress"} {}`, strings.Repeat(" ", (1<<20)+1)} {
		if err := os.WriteFile(path, []byte(wire), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := readConfig(path); err == nil {
			t.Fatal("invalid config accepted")
		}
	}
	if err := os.WriteFile(path, []byte(`{"mode":"egress"}`), 0600); err != nil {
		t.Fatal(err)
	}
	cfg, err := readConfig(path)
	if err != nil || cfg.Mode != "egress" {
		t.Fatal(err)
	}
}

type closeContextFixture struct {
	calls int
	err   error
}

func (f *closeContextFixture) CloseContext(ctx context.Context) error {
	f.calls++
	deadline, ok := ctx.Deadline()
	if !ok || time.Until(deadline) <= 0 || time.Until(deadline) > 5*time.Second {
		return errors.New("missing bounded original close context")
	}
	return f.err
}

func TestOriginalTransportClosePreservesEarlierError(t *testing.T) {
	first := errors.New("PUBLIC service failure")
	cleanup := errors.New("PUBLIC close unresolved")
	f := &closeContextFixture{err: cleanup}
	err := closeOriginalTransport(f, first)
	if f.calls != 1 || !errors.Is(err, first) || !errors.Is(err, cleanup) {
		t.Fatalf("original close result: calls=%d err=%v", f.calls, err)
	}
}

// This controls both ready observations at the shared owner lock. It does not
// claim that a real server returned at a particular scheduler instruction.
func TestEgressShutdownSelectionPreservesReadyServe(t *testing.T) {
	for _, tc := range []struct {
		name string
		err  error
	}{
		{name: "server-closed-before-selection", err: http.ErrServerClosed},
		{name: "accept-failure-before-selection", err: errors.New("PUBLIC original accept failure")},
	} {
		t.Run(tc.name, func(t *testing.T) {
			owner := &egressShutdownOwner{}
			serveResult := make(chan error, 1)
			owner.observeServe(tc.err)
			serveResult <- tc.err
			ctx, cancel := context.WithCancel(context.Background())
			cancel()
			select {
			case <-ctx.Done():
			default:
				t.Fatal("cancellation was not ready")
			}
			if len(serveResult) != 1 {
				t.Fatal("original Serve result was not ready")
			}
			observed, first := owner.beginShutdown()
			if !observed || !errors.Is(first, tc.err) {
				t.Fatalf("pre-selection Serve result was lost: observed=%v first=%v", observed, first)
			}
		})
	}
	t.Run("serve-after-selection", func(t *testing.T) {
		owner := &egressShutdownOwner{}
		if observed, first := owner.beginShutdown(); observed || first != nil {
			t.Fatalf("unobserved Serve result was invented: observed=%v first=%v", observed, first)
		}
		owner.observeServe(http.ErrServerClosed)
		if observed, first := owner.beginShutdown(); observed || !errors.Is(first, securelink.ErrUnavailable) {
			t.Fatalf("shutdown was selected twice: observed=%v first=%v", observed, first)
		}
	})
}

type egressTestTransport struct {
	called chan struct{}
	err    error
	calls  atomic.Int32
}

func (t *egressTestTransport) CloseContext(context.Context) error {
	t.calls.Add(1)
	close(t.called)
	return t.err
}

func egressTestListener(t *testing.T) (net.Listener, string) {
	t.Helper()
	dir, err := os.MkdirTemp("/tmp", "ynx-egress-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	path := filepath.Join(dir, "edge.sock")
	l, err := securelink.ListenPrivateWithCloseWitness(path, uint32(os.Geteuid()))
	if err != nil {
		t.Fatal(err)
	}
	return l, path
}

func egressTestClient(path string) *http.Client {
	return &http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", path)
	}}}
}

func TestEgressShutdownWaitsForOriginalHandler(t *testing.T) {
	listener, path := egressTestListener(t)
	entered, release := make(chan struct{}), make(chan struct{})
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	defer unblock()
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		close(entered)
		<-release
		_, _ = io.WriteString(w, "PUBLIC")
	})}
	transport := &egressTestTransport{called: make(chan struct{})}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	result := make(chan error, 1)
	go func() { result <- serveEgress(ctx, server, listener, listener, transport, 2*time.Second) }()
	client := egressTestClient(path)
	defer client.CloseIdleConnections()
	requestDone := make(chan error, 1)
	go func() {
		response, err := client.Get("http://unix/PUBLIC")
		if err == nil {
			_, err = io.ReadAll(response.Body)
			_ = response.Body.Close()
		}
		requestDone <- err
	}()
	<-entered
	cancel()
	deadline := time.Now().Add(time.Second)
	for {
		status, err := securelink.InspectOriginalPrivateListener(listener)
		if err != nil {
			t.Fatal(err)
		}
		if status.CloseConfirmed {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("original listener was not closed by shutdown")
		}
		time.Sleep(time.Millisecond)
	}
	select {
	case <-transport.called:
		t.Fatal("transport closed while the original handler was active")
	default:
	}
	select {
	case err := <-result:
		t.Fatalf("service returned before handler exited: %v", err)
	default:
	}
	unblock()
	if err := <-requestDone; err != nil {
		t.Fatal(err)
	}
	if err := <-result; err != nil || transport.calls.Load() != 1 {
		t.Fatalf("original shutdown result=%v close calls=%d", err, transport.calls.Load())
	}
}

func TestEgressShutdownTimeoutPreservesOriginalFailure(t *testing.T) {
	listener, path := egressTestListener(t)
	entered, release := make(chan struct{}), make(chan struct{})
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	defer unblock()
	server := &http.Server{Handler: http.HandlerFunc(func(http.ResponseWriter, *http.Request) { close(entered); <-release })}
	closeFailure := errors.New("PUBLIC transport close unresolved")
	transport := &egressTestTransport{called: make(chan struct{}), err: closeFailure}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	result := make(chan error, 1)
	go func() { result <- serveEgress(ctx, server, listener, listener, transport, 100*time.Millisecond) }()
	client := egressTestClient(path)
	defer client.CloseIdleConnections()
	requestDone := make(chan struct{})
	go func() {
		defer close(requestDone)
		response, err := client.Get("http://unix/PUBLIC")
		if err == nil {
			_ = response.Body.Close()
		}
	}()
	<-entered
	cancel()
	err := <-result
	if !errors.Is(err, context.DeadlineExceeded) || !errors.Is(err, closeFailure) || transport.calls.Load() != 1 {
		t.Fatalf("timeout/first close outcome: %v calls=%d", err, transport.calls.Load())
	}
	select {
	case <-requestDone:
		t.Fatal("still-blocked handler was reported as finished")
	default:
	}
	unblock()
	<-requestDone
}

type egressAcceptFailure struct {
	net.Listener
	err error
}

func (l egressAcceptFailure) Accept() (net.Conn, error) { return nil, l.err }

func TestEgressServeFailureRunsOriginalShutdown(t *testing.T) {
	listener, _ := egressTestListener(t)
	first := errors.New("PUBLIC original accept failure")
	transport := &egressTestTransport{called: make(chan struct{})}
	server := &http.Server{Handler: http.HandlerFunc(func(http.ResponseWriter, *http.Request) {})}
	err := serveEgress(context.Background(), server, egressAcceptFailure{Listener: listener, err: first}, listener, transport, time.Second)
	status, statusErr := securelink.InspectOriginalPrivateListener(listener)
	if !errors.Is(err, first) || statusErr != nil || !status.CloseConfirmed || transport.calls.Load() != 1 {
		t.Fatalf("serve failure lost original cleanup: err=%v status=%+v inspect=%v calls=%d", err, status, statusErr, transport.calls.Load())
	}
}

type egressGoexitTransport struct{ calls atomic.Int32 }

func (t *egressGoexitTransport) CloseContext(context.Context) error {
	t.calls.Add(1)
	runtime.Goexit()
	return nil
}

func TestEgressCloseGoexitRetainsServeFirstCause(t *testing.T) {
	listener, _ := egressTestListener(t)
	first := errors.New("PUBLIC original accept failure before interrupted close")
	transport := &egressGoexitTransport{}
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = serveEgress(context.Background(), &http.Server{Handler: http.HandlerFunc(func(http.ResponseWriter, *http.Request) {})}, egressAcceptFailure{Listener: listener, err: first}, listener, transport, time.Second)
	}()
	<-done
	egressShutdownCustody.Lock()
	var retained *egressShutdownOwner
	for owner := range egressShutdownCustody.live {
		if owner.listener == listener {
			retained = owner
			break
		}
	}
	egressShutdownCustody.Unlock()
	if retained == nil {
		t.Fatal("interrupted original close lost its owner")
	}
	retained.mu.Lock()
	result := retained.first
	retained.mu.Unlock()
	if !errors.Is(result, first) || !errors.Is(result, securelink.ErrUnavailable) || transport.calls.Load() != 1 {
		t.Fatalf("interrupted close lost the earlier failure: %v calls=%d", result, transport.calls.Load())
	}
}

type egressCloseFailure struct {
	net.Listener
	accepted chan struct{}
	enter    sync.Once
	err      error
	calls    atomic.Int32
}

func (l *egressCloseFailure) Accept() (net.Conn, error) {
	l.enter.Do(func() { close(l.accepted) })
	return l.Listener.Accept()
}
func (l *egressCloseFailure) Close() error {
	l.calls.Add(1)
	return errors.Join(l.Listener.Close(), l.err)
}

func TestEgressShutdownPreservesListenerCloseFailure(t *testing.T) {
	listener, _ := egressTestListener(t)
	first := errors.New("PUBLIC listener close observation")
	wrapped := &egressCloseFailure{Listener: listener, accepted: make(chan struct{}), err: first}
	transport := &egressTestTransport{called: make(chan struct{})}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	result := make(chan error, 1)
	go func() {
		result <- serveEgress(ctx, &http.Server{Handler: http.HandlerFunc(func(http.ResponseWriter, *http.Request) {})}, wrapped, listener, transport, time.Second)
	}()
	<-wrapped.accepted
	cancel()
	err := <-result
	status, inspectErr := securelink.InspectOriginalPrivateListener(listener)
	if !errors.Is(err, first) || inspectErr != nil || !status.CloseConfirmed || wrapped.calls.Load() != 1 || transport.calls.Load() != 1 {
		t.Fatalf("first listener close lost or retried: err=%v status=%+v inspect=%v listener calls=%d transport calls=%d", err, status, inspectErr, wrapped.calls.Load(), transport.calls.Load())
	}
}
func TestCommandRequiresExplicitServiceEdgePolicy(t *testing.T) {
	if err := run(config{Mode: "egress"}); !errors.Is(err, securelink.ErrBounds) {
		t.Fatal("missing policy started proxy", err)
	}
}
