//go:build unix

package main

import (
	"context"
	"crypto/sha256"
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestCheckpointStartupRejectsUnsafeFiles(t *testing.T) {
	if os.Getenv("YNX_CHECKPOINT_STARTUP_TEST") == "1" {
		flag.CommandLine = flag.NewFlagSet(os.Args[0], flag.ContinueOnError)
		os.Args = append(os.Args[:1], os.Args[3:]...)
		if err := run(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		os.Exit(0)
	}
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("original Network host test requires Darwin or Linux")
	}
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	data := []byte("{}")
	pin := fmt.Sprintf("%x", sha256.Sum256(data))
	regular := filepath.Join(dir, "regular.json")
	if err := os.WriteFile(regular, data, 0600); err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(dir, "alias.json")
	if err := os.Symlink(regular, alias); err != nil {
		t.Fatal(err)
	}
	oversize := filepath.Join(dir, "oversize.json")
	if err := os.WriteFile(oversize, data, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(oversize, (16<<20)+1); err != nil {
		t.Fatal(err)
	}
	fifo := filepath.Join(dir, "checkpoint.pipe")
	if err := syscall.Mkfifo(fifo, 0600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, file string
	}{
		{"symlink", alias},
		{"oversize", oversize},
		{"fifo-without-writer", fifo},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dataDir := filepath.Join(t.TempDir(), "network")
			if err := os.Mkdir(dataDir, 0700); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, executable, "-test.run=^TestCheckpointStartupRejectsUnsafeFiles$", "--",
				"--data-dir", dataDir, "--anchor", tc.file, "--anchor-pin", pin,
				"--anchor-source", "isolated operator fixture", "--rpc", "http://127.0.0.1:1")
			cmd.Env = append(os.Environ(), "YNX_CHECKPOINT_STARTUP_TEST=1")
			output, err := cmd.CombinedOutput()
			if ctx.Err() != nil || err == nil || !strings.Contains(string(output), "unsafe public file or bound") ||
				strings.Contains(string(output), "Open:") {
				t.Fatalf("unsafe checkpoint startup: err=%v, ctx=%v, output=%s", err, ctx.Err(), output)
			}
		})
	}
}

func TestCheckpointCheckOnlyRejectsWithoutOpeningService(t *testing.T) {
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	raw := []byte(`{"version":"not-classic"}`)
	bad := filepath.Join(dir, "invalid.json")
	if err := os.WriteFile(bad, raw, 0600); err != nil {
		t.Fatal(err)
	}
	pin := fmt.Sprintf("%x", sha256.Sum256(raw))
	normal := []string{"--check-anchor", "--anchor", bad, "--anchor-pin", pin, "--anchor-source", "independent QA"}
	for _, args := range [][]string{normal, normal[:len(normal)-2], append(append([]string(nil), normal...), "--data-dir", filepath.Join(dir, "probe-service")), append(append([]string(nil), normal...), "extra")} {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		cmd := exec.CommandContext(ctx, executable, append([]string{"-test.run=^TestCheckpointStartupRejectsUnsafeFiles$", "--"}, args...)...)
		cmd.Env = append(os.Environ(), "YNX_CHECKPOINT_STARTUP_TEST=1")
		out, err := cmd.CombinedOutput()
		state := ctx.Err()
		cancel()
		if err == nil || state != nil || !strings.Contains(string(out), "checkpoint") || strings.Contains(string(out), "Open:") {
			t.Fatalf("check-only unexpectedly accepted or started a service: %v %v %s", err, state, out)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "probe-service")); !os.IsNotExist(err) {
		t.Fatalf("check-only changed the service data directory: %v", err)
	}
}
