//go:build unix

package main

import (
	"context"
	"errors"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestGatewayProcessReportsBoundListener(t *testing.T) {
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
