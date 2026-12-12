package main_test

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// Existing cmd CI discovers this wrapper. The package-local tests have private
// fixture custody access; no replaceable factory is exported by production code.
// Children re-exec the existing package test image, not a new full Go helper.
func TestNetworkCurrent4TransportModule(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("AF_UNIX ownership requires supported platform")
	}
	cwd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Clean(filepath.Join(cwd, "../.."))
	command := exec.Command(filepath.Join(runtime.GOROOT(), "bin", "go"), "test", "-mod=readonly", "-race", "-p", "1", "./apps/network/internal/current4transport", "-run", "^TestCurrent4TransportModule$", "-count=1", "-v")
	command.Dir = root
	command.Env = append(os.Environ(), "GOMAXPROCS=2")
	raw, err := command.CombinedOutput()
	t.Log(string(raw))
	if err != nil {
		t.Fatal("Current4 module target", err)
	}
	if !strings.Contains(string(raw), "--- PASS: TestCurrent4TransportModule") {
		t.Fatal("module target did not execute")
	}
}
