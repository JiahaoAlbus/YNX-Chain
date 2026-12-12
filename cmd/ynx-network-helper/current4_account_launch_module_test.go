package main_test

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestNetworkCurrent4AccountLaunchModule(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("original AF_UNIX launch only")
	}
	cwd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	command := exec.Command(filepath.Join(runtime.GOROOT(), "bin", "go"), "test", "-mod=readonly", "-race", "-p", "1", "./apps/network/internal/current4transport", "-run", "^TestCurrent4AccountLaunchModule$", "-count=1", "-v")
	command.Dir = filepath.Clean(filepath.Join(cwd, "../.."))
	command.Env = append(os.Environ(), "GOMAXPROCS=2")
	raw, err := command.CombinedOutput()
	t.Log(string(raw))
	if err != nil {
		t.Fatal("account launch target", err)
	}
	if !strings.Contains(string(raw), "--- PASS: TestCurrent4AccountLaunchModule") {
		t.Fatal("new target did not run")
	}
}
