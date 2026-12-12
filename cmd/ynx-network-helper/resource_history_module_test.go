package main_test

import (
	"context"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func TestNetworkResourceHistoryModule(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, filepath.Join(runtime.GOROOT(), "bin/go"), "test", "-mod=readonly", "-p", "1", "-race", "-count=1", "./apps/network/contribution", "./apps/network/localipc", "-run", "^TestResourceHistory")
	command.Dir = "../.."
	if output, err := command.CombinedOutput(); err != nil {
		t.Fatalf("actual original resource history module: %s %v", output, err)
	} else {
		t.Logf("PUBLIC_CONTROLLED resource history module: %s", output)
	}
}
