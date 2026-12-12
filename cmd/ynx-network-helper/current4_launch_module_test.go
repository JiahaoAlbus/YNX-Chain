package main_test

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestNetworkCurrent4LaunchModule(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("AF_UNIX launch requires supported platform")
	}
	cwd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	command := exec.Command(filepath.Join(runtime.GOROOT(), "bin", "go"), "test", "-mod=readonly", "-race", "-p", "1", "./apps/network/internal/current4transport", "-run", "^TestCurrent4LaunchModule$", "-count=1", "-v")
	command.Dir = filepath.Clean(filepath.Join(cwd, "../.."))
	command.Env = append(os.Environ(), "GOMAXPROCS=2")
	raw, err := command.CombinedOutput()
	t.Log(string(raw))
	if err != nil {
		t.Fatal("Current4 launch module target", err)
	}
	if !strings.Contains(string(raw), "--- PASS: TestCurrent4LaunchModule") {
		t.Fatal("launch target did not execute")
	}
}

// Compile the parent's actual private mother and PUBLIC entry once, then feed
// it from the real Go LaunchOwner. All temporary output follows normal TMPDIR.
func TestNetworkCurrent4LaunchMotherInterop(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("this original C++ mother build path verified on macOS only")
	}
	cwd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Clean(filepath.Join(cwd, "../.."))
	dir := t.TempDir()
	binaryPath := filepath.Join(dir, "public-native-mother-test")
	compile := exec.Command("/usr/bin/clang++", "-std=c++17", "-Wall", "-Wextra", "-Werror", "-Wno-deprecated-declarations", "-fsanitize=address,undefined", "-fno-omit-frame-pointer", filepath.Join(root, "apps/network/qa/current4_launch_private.cpp"), filepath.Join(root, "apps/network/qa/account_proof_channel_private.cpp"), filepath.Join(root, "apps/network/qa/current4_launch_private_test.cpp"), "-lproc", "-o", binaryPath)
	raw, err := compile.CombinedOutput()
	if err != nil {
		t.Fatalf("actual private mother compile: %v %s", err, raw)
	}
	image, err := os.ReadFile(binaryPath)
	if err != nil {
		t.Fatal(err)
	}
	pin := sha256.Sum256(image)
	binaryPath, err = filepath.EvalSymlinks(binaryPath)
	if err != nil {
		t.Fatal(err)
	}
	command := exec.Command(filepath.Join(runtime.GOROOT(), "bin", "go"), "test", "-mod=readonly", "-race", "-p", "1", "./apps/network/internal/current4transport", "-run", "^TestCurrent4LaunchMotherInterop$", "-count=1", "-v")
	command.Dir = root
	command.Env = append(os.Environ(), "GOMAXPROCS=2", "YNX_CURRENT4_MOTHER_FIXTURE="+binaryPath, "YNX_CURRENT4_MOTHER_SHA256="+hex.EncodeToString(pin[:]))
	raw, err = command.CombinedOutput()
	t.Log(string(raw))
	if err != nil {
		t.Fatal("actual private mother interop", err)
	}
	if !strings.Contains(string(raw), "--- PASS: TestCurrent4LaunchMotherInterop") {
		t.Fatal("mother target did not execute")
	}
}
