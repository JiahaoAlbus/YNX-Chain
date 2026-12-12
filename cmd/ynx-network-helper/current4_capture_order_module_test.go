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

func TestNetworkCurrent4CaptureOrderModule(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("actual Darwin LOCAL_PEERPID timing boundary")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	cwd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	command := exec.CommandContext(ctx, filepath.Join(runtime.GOROOT(), "bin/go"), "test", "-mod=readonly", "-race", "-p", "1", "-count=1", "-v", "./apps/network/internal/current4transport", "-run", "^TestCurrent4CaptureOrderModule$")
	command.Dir = filepath.Clean(filepath.Join(cwd, "../.."))
	command.Env = append(os.Environ(), "GOMAXPROCS=2", "GOTOOLCHAIN=local")
	raw, err := command.CombinedOutput()
	t.Log(string(raw))
	if err != nil || !strings.Contains(string(raw), "--- PASS: TestCurrent4CaptureOrderModule") || !strings.Contains(string(raw), "ACTUAL BEFORE FIRST CAPTURE") || strings.Contains(string(raw), "--- SKIP:") {
		t.Fatal("actual same-generation capture order", err)
	}
}
