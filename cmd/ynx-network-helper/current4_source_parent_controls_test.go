package main_test

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestNetworkSourceParentLocalControls(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	cwd, e := os.Getwd()
	if e != nil {
		t.Fatal(e)
	}
	root := filepath.Clean(filepath.Join(cwd, "../.."))
	for _, v := range []struct{ name, pkg, pattern, marker string }{{"clock-and-frame", "./apps/network/internal/current4transport/sourceparent", "^TestSourceParent(FrameBounds|OriginalClockRace)$", "--- PASS: TestSourceParentOriginalClockRace"}, {"separate-custody", "./apps/network/internal/current4transport", "^TestSourceParentSeparateCleanupDebtRetained$", "--- PASS: TestSourceParentSeparateCleanupDebtRetained"}} {
		t.Run(v.name, func(t *testing.T) {
			c := exec.CommandContext(ctx, filepath.Join(runtime.GOROOT(), "bin/go"), "test", "-mod=readonly", "-race", "-p", "1", "-count=1", "-v", v.pkg, "-run", v.pattern)
			c.Dir = root
			c.Env = append(os.Environ(), "GOTOOLCHAIN=local", "GOMAXPROCS=2")
			raw, e := c.CombinedOutput()
			t.Log(string(raw))
			if e != nil || !strings.Contains(string(raw), v.marker) {
				t.Fatal("original Source parent local control", e)
			}
		})
	}
}
