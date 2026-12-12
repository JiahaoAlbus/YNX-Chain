package main_test

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestNetworkSourceBoundAccountModule(t *testing.T) {
	runSourceAccountFixture(t, "./apps/network/internal/current4transport", "^TestSourceBoundAccountAcquisitionInterop$", "PUBLIC_SOURCE_ACCOUNT_source-normal_BOUNDARY_COMPLETE_NOT_ROOT", true)
}

func TestNetworkSourceParentContextModule(t *testing.T) {
	runSourceAccountFixture(t, "./apps/network/internal/current4transport/sourceparent", "^TestSourceParentCPPContextInterop$", "actual context done:", false)
}

func runSourceAccountFixture(t *testing.T, targetPackage, pattern, marker string, legacyCheck bool) {
	t.Helper()
	if runtime.GOOS != "darwin" {
		t.Skip("actual private Native mother currently macOS")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	common := []string{"-std=c++17", "-Wall", "-Wextra", "-Werror", "-Wno-deprecated-declarations", "-fsanitize=address,undefined", "-fno-omit-frame-pointer", "-pthread"}
	// Required compatibility delta: an unused new acquisition declaration may
	// not force old physical-only callers to link Auth or generic replacements.
	if legacyCheck {
		legacy := append([]string(nil), common...)
		for _, name := range []string{"current4_launch_private.cpp", "account_proof_channel_private.cpp", "current4_launch_private_test.cpp"} {
			legacy = append(legacy, filepath.Join(root, "apps/network/qa", name))
		}
		legacy = append(legacy, "-lproc", "-o", filepath.Join(dir, "legacy-no-auth"))
		if raw, err := exec.CommandContext(ctx, "/usr/bin/clang++", legacy...).CombinedOutput(); err != nil {
			t.Fatalf("legacy physical-only Auth-free link: %v %s", err, raw)
		}
	}
	auth := "/Volumes/西部数据/YNX-large-work/auth-owned-r258/mobile-registered-custody-source-successor/qualified-original-successor/registered-receipt-successor/native-directory-matching-r2/final-r2/source"
	child := "/Volumes/西部数据/YNX-large-work/auth-owned-r258/mobile-registered-custody-source-successor/qualified-original-successor/account-host-source-binding-successor/final-host-binding-nSKWAw/source"
	sdk := "/Volumes/西部数据/YNX-large-work/wallet-auth-owned-ci-20261026/sdk49-mobile-genuine-ledger-receipt-contract-20261107/core-paired-host-contract-successor/source"
	args := append([]string(nil), common...)
	args = append(args, "-I"+auth, "-I"+child, "-I"+sdk)
	for _, name := range []string{"current4_launch_private.cpp", "account_proof_channel_private.cpp", "account_source_acquisition_private.cpp", "account_source_acquisition_private_test.cpp"} {
		args = append(args, filepath.Join(root, "apps/network/qa", name))
	}
	binary := filepath.Join(dir, "PUBLIC-source-account")
	args = append(args, "-lproc", "-o", binary)
	if raw, err := exec.CommandContext(ctx, "/usr/bin/clang++", args...).CombinedOutput(); err != nil {
		t.Fatalf("source account actual header/implementation compile: %v %s", err, raw)
	}
	raw, err := os.ReadFile(binary)
	if err != nil {
		t.Fatal(err)
	}
	pin := sha256.Sum256(raw)
	binary, err = filepath.EvalSymlinks(binary)
	if err != nil {
		t.Fatal(err)
	}
	command := exec.CommandContext(ctx, filepath.Join(runtime.GOROOT(), "bin/go"), "test", "-mod=readonly", "-p", "1", "-race", "-count=1", "-v", targetPackage, "-run", pattern)
	command.Dir = root
	command.Env = append(os.Environ(), "GOTOOLCHAIN=local", "GOMAXPROCS=2", "YNX_SOURCE_ACCOUNT_FIXTURE="+binary, "YNX_SOURCE_ACCOUNT_PIN="+hex.EncodeToString(pin[:]))
	raw, err = command.CombinedOutput()
	t.Log(string(raw))
	if err != nil || !strings.Contains(string(raw), "--- PASS:") || !strings.Contains(string(raw), marker) || strings.Contains(string(raw), "--- SKIP:") {
		t.Fatalf("PUBLIC Source boundary against actual normal launch: %v", err)
	}
}
