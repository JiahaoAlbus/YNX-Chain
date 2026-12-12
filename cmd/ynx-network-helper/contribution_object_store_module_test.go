package main_test

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func TestNetworkObjectStoreModule(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, filepath.Join(runtime.GOROOT(), "bin/go"), "test", "-mod=readonly", "-p", "1", "-race", "-count=1", "./apps/network/contribution", "-run", "^TestObjectStore")
	command.Dir = "../.."
	command.Env = append(os.Environ(), "GOTOOLCHAIN=local", "GOMAXPROCS=2")
	if output, err := command.CombinedOutput(); err != nil {
		t.Fatalf("controlled PUBLIC object store: %v %s", err, output)
	} else {
		t.Logf("PUBLIC_CONTROLLED object store module: %s", output)
	}
}
