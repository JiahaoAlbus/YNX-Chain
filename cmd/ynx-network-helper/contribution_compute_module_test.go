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

func TestNetworkBoundedComputeModule(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	for _, target := range []string{"./apps/network/contribution", "./apps/network/wasmworker"} {
		args := []string{"test", "-mod=readonly", "-p", "1", "-race", "-count=1", "-run", "^TestBoundedCompute", "-v"}
		cmd := exec.CommandContext(ctx, filepath.Join(runtime.GOROOT(), "bin/go"), args...)
		if target == "./apps/network/contribution" {
			cmd.Dir = "../.."
			cmd.Args = append(cmd.Args, target)
		} else {
			cmd.Dir = "../../apps/network/wasmworker"
			cmd.Args = append(cmd.Args, ".")
		}
		cmd.Env = append(os.Environ(), "GOTOOLCHAIN=local", "GOMAXPROCS=2")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("controlled compute %s: %v %s", target, err, out)
		} else {
			t.Logf("%s", out)
		}
	}
}
