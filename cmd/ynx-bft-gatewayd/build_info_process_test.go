package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
)

func TestGatewayBuildInfoIgnoresServiceConfig(t *testing.T) {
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
	work := t.TempDir()
	run := func(env []string, args ...string) ([]byte, string, error) {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, binary, args...)
		cmd.Dir, cmd.Env = work, env
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		raw, err := cmd.Output()
		return raw, stderr.String(), err
	}
	expected, stderr, err := run([]string{}, "--build-info")
	var identity buildinfo.Info
	if err != nil || stderr != "" || json.Unmarshal(expected, &identity) != nil || buildinfo.Normalize(identity) != identity {
		t.Fatalf("clean build observation: %q, %q, %v", expected, stderr, err)
	}
	t.Run("positional-arguments", func(t *testing.T) {
		for _, args := range [][]string{
			{"--build-info", "extra", "--migration-height", "invalid"},
			{"--build-info", "--", "extra"},
			{"--build-info=false", "extra", "--http", "invalid-address"},
		} {
			raw, stderr, err := run([]string{"YNX_BFT_GATEWAY_MIGRATION_HEIGHT=invalid"}, args...)
			var exit *exec.ExitError
			if !errors.As(err, &exit) || exit.ExitCode() != 2 || len(raw) != 0 ||
				stderr != "unexpected positional arguments; use --help for Gateway options\n" {
				t.Fatalf("expected command-line refusal for %q: %q, %q, %v", args, raw, stderr, err)
			}
		}
	})
	for _, tc := range []struct {
		name    string
		input   string
		failure string
	}{
		{"cutover-environment", "YNX_BFT_GATEWAY_PUBLIC_CUTOVER_AUTHORIZED=invalid", "YNX_BFT_GATEWAY_PUBLIC_CUTOVER_AUTHORIZED must be true or false"},
		{"migration-environment", "YNX_BFT_GATEWAY_MIGRATION_HEIGHT=unconfigured", "YNX_BFT_GATEWAY_MIGRATION_HEIGHT must be an unsigned integer"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			env := []string{tc.input, "YNX_BFT_GATEWAY_HTTP_ADDR=invalid-address", "YNX_BFT_GATEWAY_COMET_RPC_URL=invalid-rpc"}
			// Normal startup retains its original configuration rejection even
			// when explicit startup flags are present.
			raw, stderr, err := run(env, "--build-info=false", "--public-cutover-authorized=false", "--migration-height=0")
			var exit *exec.ExitError
			if !errors.As(err, &exit) || exit.ExitCode() != 1 || len(raw) != 0 ||
				!strings.Contains(stderr, tc.failure) || strings.Contains(stderr, "listening") {
				t.Fatalf("normal mode changed its original configuration refusal: %q, %q, %v", raw, stderr, err)
			}
			raw, stderr, err = run(env, "--http", "invalid-address", "--build-info")
			if err != nil || stderr != "" || !bytes.Equal(raw, expected) {
				t.Fatalf("build observation depends on runtime configuration: %q, %q, %v", raw, stderr, err)
			}
		})
	}
}
