package main

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestABCIStartRejectsPositionalsBeforeState(t *testing.T) {
	binary := os.Getenv("YNX_ABCI_STARTUP_TEST_BINARY")
	if binary == "" {
		binary = filepath.Join(t.TempDir(), "ynx-abci")
		ctx, cancel := context.WithTimeout(t.Context(), 90*time.Second)
		defer cancel()
		build := exec.CommandContext(ctx, "go", "build", "-mod=readonly", "-p", "1", "-o", binary, ".")
		if raw, err := build.CombinedOutput(); err != nil {
			t.Fatalf("build normal ABCI executable: %v\n%s", err, raw)
		}
	}
	for _, tc := range []struct {
		name string
		args []string
	}{
		{"before-later-flag", []string{"unexpected", "-transport", "grpc"}},
		{"after-delimiter", []string{"--", "unexpected"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			directory := t.TempDir()
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			args := append([]string{"-migration-state", "missing.json", "-state", "application.json"}, tc.args...)
			command := exec.CommandContext(ctx, binary, args...)
			command.Dir, command.Env = directory, []string{}
			raw, err := command.CombinedOutput()
			var exit *exec.ExitError
			if !errors.As(err, &exit) || exit.ExitCode() != 2 || !strings.Contains(string(raw), "unexpected positional arguments") {
				t.Fatalf("ABCI did not reject extra arguments before startup: %v\n%s", err, raw)
			}
			entries, err := os.ReadDir(directory)
			if err != nil || len(entries) != 0 {
				t.Fatalf("ABCI touched the state directory: %v, %v", entries, err)
			}
		})
	}
}
