package main_test

import (
	"context"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

// The original cmd-only CI must exercise the actual Go-generated workers and
// FS contract as well as the normal helper /sw.js endpoint in this package.
func TestNetworkOfflineBundleModule(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, filepath.Join(runtime.GOROOT(), "bin/go"), "test", "-mod=readonly", "-p", "1", "-race", "-count=1", "./apps/network/web", "-run", "^TestEmbeddedShell")
	command.Dir = "../.."
	if raw, err := command.CombinedOutput(); err != nil {
		t.Fatalf("actual embedded shell version/lifecycle: %v %s", err, raw)
	} else {
		t.Log(string(raw))
	}
}
