//go:build unix

package main

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

func gatewayBindTestBinary(t *testing.T) string {
	t.Helper()
	binary := os.Getenv("YNX_BFT_GATEWAY_STARTUP_TEST_BINARY")
	if binary == "" {
		ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		defer cancel()
		binary = filepath.Join(t.TempDir(), "ynx-bft-gatewayd")
		build := exec.CommandContext(ctx, "go", "build", "-mod=readonly", "-p", "1", "-o", binary, ".")
		if raw, err := build.CombinedOutput(); err != nil {
			t.Fatalf("build normal Gateway: %v\n%s", err, raw)
		}
	}
	return binary
}

func TestGatewayProcessRefusesInvalidCometURLBeforeBinding(t *testing.T) {
	binary := gatewayBindTestBinary(t)
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	ctx, cancel := context.WithTimeout(t.Context(), 8*time.Second)
	defer cancel()
	const expected = "CometBFT RPC URL must use HTTP or HTTPS and include a host"
	for _, tc := range []struct {
		name string
		arg  string
		env  string
	}{
		{name: "unsupported-flag-scheme", arg: "ftp://127.0.0.1/rpc"},
		{name: "missing-environment-host", env: "http:///rpc"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			args := []string{"--http", listener.Addr().String()}
			env := []string{}
			if tc.arg != "" {
				args = append(args, "--comet-rpc", tc.arg)
			} else {
				env = append(env, "YNX_BFT_GATEWAY_COMET_RPC_URL="+tc.env)
			}
			process := exec.CommandContext(ctx, binary, args...)
			process.Dir, process.Env = dir, env
			raw, err := process.CombinedOutput()
			var exit *exec.ExitError
			if !errors.As(err, &exit) || exit.ExitCode() != 1 || !strings.Contains(string(raw), expected) ||
				strings.Contains(string(raw), "listening") || strings.Contains(string(raw), syscall.EADDRINUSE.Error()) {
				t.Fatalf("expected RPC configuration refusal before binding: %v\n%s", err, raw)
			}

			info := exec.CommandContext(ctx, binary, append(args, "--build-info")...)
			info.Dir, info.Env = dir, env
			raw, err = info.CombinedOutput()
			if err != nil || !json.Valid(raw) {
				t.Fatalf("build identity depends on service configuration: %v\n%s", err, raw)
			}
		})
	}
}

func TestGatewayProcessReportsBoundListener(t *testing.T) {
	binary := gatewayBindTestBinary(t)
	const listenLog = "YNX BFT Gateway listening on http://"
	newProcess := func(ctx context.Context, dir, address string) *exec.Cmd {
		process := exec.CommandContext(ctx, binary, "--http", address)
		process.Dir, process.Env = dir, []string{}
		return process
	}

	t.Run("occupied-port", func(t *testing.T) {
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer listener.Close()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		raw, err := newProcess(ctx, t.TempDir(), listener.Addr().String()).CombinedOutput()
		var exit *exec.ExitError
		if !errors.As(err, &exit) || exit.ExitCode() != 1 || !strings.Contains(string(raw), syscall.EADDRINUSE.Error()) {
			t.Fatalf("normal startup did not report the bind error: %v\n%s", err, raw)
		}
		if strings.Contains(string(raw), listenLog) {
			t.Fatalf("Gateway reported a listener despite a bind failure:\n%s", raw)
		}
	})

	t.Run("allocated-port", func(t *testing.T) {
		ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		dir := t.TempDir()
		log, err := os.Create(filepath.Join(dir, "gateway.log"))
		if err != nil {
			t.Fatal(err)
		}
		defer log.Close()
		process := newProcess(ctx, dir, "127.0.0.1:0")
		process.Env = []string{"YNX_BFT_GATEWAY_COMET_RPC_URL=https://fixture-user:fixture-password@127.0.0.1:27757/fixture-path?selector=fixture-value#fixture-fragment"}
		process.Stderr = log
		if err := process.Start(); err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		go func() { done <- process.Wait(); close(done) }()
		defer func() { _ = process.Process.Kill(); <-done }()

		ticker := time.NewTicker(10 * time.Millisecond)
		defer ticker.Stop()
		for {
			raw, err := os.ReadFile(log.Name())
			if err != nil {
				t.Fatal(err)
			}
			_, suffix, found := strings.Cut(string(raw), listenLog)
			line, _, complete := strings.Cut(suffix, "\n")
			if found && complete {
				address, upstream, _ := strings.Cut(line, " with private CometBFT RPC ")
				if upstream != "https://127.0.0.1:27757" {
					t.Fatalf("listener log did not report only the upstream origin: %q", upstream)
				}
				host, port, err := net.SplitHostPort(address)
				if err != nil || host != "127.0.0.1" || port == "0" {
					t.Fatalf("Gateway did not report its allocated address: %q", address)
				}
				conn, err := (&net.Dialer{}).DialContext(ctx, "tcp", address)
				if err != nil {
					t.Fatalf("Gateway reported a socket that was not listening: %v", err)
				}
				_ = conn.Close()
				break
			}
			select {
			case err := <-done:
				t.Fatalf("Gateway exited before reporting its socket: %v\n%s", err, raw)
			case <-ctx.Done():
				t.Fatalf("Gateway did not report its socket: %v\n%s", ctx.Err(), raw)
			case <-ticker.C:
			}
		}
		if err := process.Process.Signal(syscall.SIGTERM); err != nil {
			t.Fatal(err)
		}
		if err := <-done; err != nil {
			t.Fatalf("Gateway did not stop cleanly after binding: %v", err)
		}
	})
}

func TestGatewayProcessSecondSignalInterruptsHealthDrain(t *testing.T) {
	binary := gatewayBindTestBinary(t)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	entered, release := make(chan struct{}), make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/status" {
			t.Errorf("unexpected upstream path: %s", r.URL.Path)
			http.NotFound(w, r)
			return
		}
		close(entered)
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer upstream.Close()
	defer close(release)

	dir := t.TempDir()
	log, err := os.Create(filepath.Join(dir, "gateway.log"))
	if err != nil {
		t.Fatal(err)
	}
	defer log.Close()
	process := exec.CommandContext(ctx, binary, "--http", "127.0.0.1:0", "--comet-rpc", upstream.URL)
	process.Dir, process.Env, process.Stderr = dir, []string{}, log
	if err := process.Start(); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- process.Wait(); close(done) }()
	defer func() { _ = process.Process.Kill(); <-done }()

	const listenLog = "YNX BFT Gateway listening on http://"
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	var address string
	for address == "" {
		raw, err := os.ReadFile(log.Name())
		if err != nil {
			t.Fatal(err)
		}
		_, suffix, found := strings.Cut(string(raw), listenLog)
		if bind, _, complete := strings.Cut(suffix, " with private CometBFT RPC "); found && complete {
			address = bind
			break
		}
		select {
		case err := <-done:
			t.Fatalf("Gateway exited during startup: %v\n%s", err, raw)
		case <-ctx.Done():
			t.Fatal("Gateway did not bind")
		case <-ticker.C:
		}
	}
	requestDone := make(chan struct{})
	go func() {
		defer close(requestDone)
		client := &http.Client{Timeout: 8 * time.Second}
		if reply, err := client.Get("http://" + address + "/health"); err == nil {
			_ = reply.Body.Close()
		}
	}()
	select {
	case <-entered:
	case <-requestDone:
		t.Fatal("health request exited before reaching the fixture")
	case <-ctx.Done():
		t.Fatal("health request did not reach the fixture")
	}
	if err := process.Process.Signal(syscall.SIGTERM); err != nil {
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
			t.Fatal("first signal did not close the listener")
		case <-ticker.C:
		}
	}
	select {
	case err := <-done:
		t.Fatalf("first signal did not leave the admitted health request draining: %v", err)
	case <-requestDone:
		t.Fatal("first signal interrupted the admitted health request")
	default:
	}
	if err := process.Process.Signal(syscall.SIGTERM); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		var exit *exec.ExitError
		if !errors.As(err, &exit) {
			t.Fatalf("expected the second signal to terminate the draining process: %v", err)
		}
		status, ok := exit.Sys().(syscall.WaitStatus)
		if !ok || !status.Signaled() || status.Signal() != syscall.SIGTERM {
			t.Fatalf("process did not exit on the second SIGTERM: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("Gateway ignored the second SIGTERM while draining")
	}
}
