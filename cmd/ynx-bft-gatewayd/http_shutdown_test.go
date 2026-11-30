//go:build unix

package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

func TestGatewayProcessDrainsActiveObservation(t *testing.T) {
	binary := os.Getenv("YNX_BFT_GATEWAY_STARTUP_TEST_BINARY")
	if binary == "" {
		binary = filepath.Join(t.TempDir(), "ynx-bft-gatewayd")
		build := exec.Command("go", "build", "-mod=readonly", "-p", "1", "-o", binary, ".")
		if raw, err := build.CombinedOutput(); err != nil {
			t.Fatalf("build normal Gateway: %v\n%s", err, raw)
		}
	}
	for _, tc := range []struct {
		name   string
		signal os.Signal
	}{{"supervisor-sigterm", syscall.SIGTERM}, {"interactive-sigint", os.Interrupt}} {
		t.Run(tc.name, func(t *testing.T) { testGatewayProcessDrainsObservation(t, binary, tc.signal) })
	}
}

func testGatewayProcessDrainsObservation(t *testing.T, binary string, signal os.Signal) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	entered, release := make(chan struct{}), make(chan struct{})
	var signalEntry, releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/status" {
			http.Error(w, "unexpected local RPC path", http.StatusBadRequest)
			return
		}
		signalEntry.Do(func() { close(entered) })
		select {
		case <-release:
			w.WriteHeader(http.StatusServiceUnavailable)
		case <-r.Context().Done():
		}
	}))
	defer upstream.Close()
	defer unblock()

	reservation, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := reservation.Addr().String()
	_ = reservation.Close()
	workdir := t.TempDir()
	launch := func() (*exec.Cmd, <-chan error, string) {
		t.Helper()
		logFile, err := os.CreateTemp(workdir, "gateway-*.log")
		if err != nil {
			t.Fatal(err)
		}
		process := exec.CommandContext(ctx, binary)
		process.Dir = workdir
		process.Env = []string{
			"YNX_BFT_GATEWAY_HTTP_ADDR=" + address, "YNX_BFT_GATEWAY_COMET_RPC_URL=" + upstream.URL,
			"YNX_BFT_GATEWAY_PUBLIC_CUTOVER_AUTHORIZED=false",
			"YNX_BFT_GATEWAY_PQ_OBSERVER_NODE_ID=" + strings.Repeat("1", 40),
			"YNX_BFT_GATEWAY_PQ_OBSERVER_NATIVE_GENESIS=" + strings.Repeat("2", 64),
			"YNX_BFT_GATEWAY_PQ_OBSERVER_COMET_GENESIS=" + strings.Repeat("3", 64),
			"YNX_BFT_GATEWAY_PQ_OBSERVER_MIGRATION_STATE=" + strings.Repeat("4", 64),
		}
		process.Stdout, process.Stderr = logFile, logFile
		err = process.Start()
		_ = logFile.Close()
		if err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		go func() { done <- process.Wait(); close(done) }()
		t.Cleanup(func() { _ = process.Process.Kill(); <-done })
		for {
			connection, err := net.DialTimeout("tcp", address, 50*time.Millisecond)
			if err == nil {
				_ = connection.Close()
				return process, done, logFile.Name()
			}
			select {
			case err := <-done:
				log, _ := os.ReadFile(logFile.Name())
				t.Fatalf("normal Gateway exited during startup: %v\n%s", err, log)
			case <-ctx.Done():
				t.Fatal("normal Gateway did not listen on loopback")
			case <-time.After(15 * time.Millisecond):
			}
		}
	}
	client := &http.Client{Transport: &http.Transport{DisableKeepAlives: true}, Timeout: 7 * time.Second}
	defer client.CloseIdleConnections()
	target := "http://" + address + "/ide/contracts/0x" + strings.Repeat("f", 40) + "/pq-execution-state?height=4"
	read := func() ([]byte, error) {
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, target, nil)
		if err != nil {
			return nil, err
		}
		reply, err := client.Do(request)
		if err != nil {
			return nil, err
		}
		defer reply.Body.Close()
		if reply.StatusCode != http.StatusBadGateway || reply.Header.Get("Cache-Control") != "no-store" {
			return nil, errors.New("observer did not retain its upstream-unavailable response")
		}
		return io.ReadAll(reply.Body)
	}

	process, done, logPath := launch()
	type readback struct {
		body []byte
		err  error
	}
	result := make(chan readback, 1)
	go func() { raw, err := read(); result <- readback{raw, err} }()
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal("Gateway did not begin the selected observation")
	}
	if err := process.Process.Signal(signal); err != nil {
		t.Fatal(err)
	}
	for {
		connection, err := net.DialTimeout("tcp", address, 50*time.Millisecond)
		if err != nil {
			break
		}
		_ = connection.Close()
		select {
		case <-ctx.Done():
			t.Fatal("Gateway did not close its listener at shutdown")
		case <-time.After(15 * time.Millisecond):
		}
	}
	select {
	case err := <-done:
		raw, _ := os.ReadFile(logPath)
		t.Fatalf("Gateway exited before the admitted observation completed: %v\n%s", err, raw)
	case <-time.After(40 * time.Millisecond):
	}
	unblock()
	var before []byte
	select {
	case received := <-result:
		if received.err != nil || string(received.body) != "{\"error\":\"configured Comet RPC did not return successful HTTP\"}\n" {
			t.Fatalf("admitted response lost: %q %v", received.body, received.err)
		}
		before = received.body
	case <-ctx.Done():
		t.Fatal("admitted observation did not finish")
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Gateway drain exited with %v", err)
		}
	case <-ctx.Done():
		t.Fatal("Gateway did not exit after draining")
	}

	restarted, coldDone, _ := launch()
	after, err := read()
	if err != nil || !bytes.Equal(before, after) {
		t.Fatalf("cold start changed the observation refusal: %q %v", after, err)
	}
	if err := restarted.Process.Signal(signal); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-coldDone:
		if err != nil {
			t.Fatalf("cold Gateway exit: %v", err)
		}
	case <-ctx.Done():
		t.Fatal("cold Gateway did not exit")
	}
	t.Logf("closed listener, drained admitted observation and restarted with the same refusal under %s", signal)
}
