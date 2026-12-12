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

// Actual private launch/channel sources, PUBLIC original SDK frame DATA peer.
// No account, proof factory, Source or production authorization is supplied.
func TestNetworkAccountProofGenuineChannelModule(t *testing.T) {
	runAccountProofGenuineChannel(t, "^TestCurrent4AccountLaunchMotherInterop$/^(normal|oversize|replyoversize|truncated|cancel)$", "PUBLIC_GENUINE_ACCOUNT_CHANNEL_normal_")
}

func TestNetworkAccountProofGenuineBodyModule(t *testing.T) {
	runAccountProofGenuineChannel(t, "^TestCurrent4AccountLaunchMotherInterop$/^body$", "PUBLIC_BODY_ORIGINAL_FRAME_BYTES=")
}

func TestNetworkAccountProofPhysicalLimitsModule(t *testing.T) {
	runAccountProofGenuineChannel(t, "^TestCurrent4AccountLaunchMotherInterop$/^(initialdeadline|timeout|concurrentclose|maxframe)$", "PUBLIC_MAX_FRAME_BYTES=")
}

func TestNetworkAccountEngineUnmintedLifecycleModule(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, filepath.Join(runtime.GOROOT(), "bin/go"), "test", "-mod=readonly", "-race", "-p", "1", "-count=1", "-v", "./apps/network/internal/accountengine", "-run", "^TestAccountEngine(UnmintedLifecycleRejected|LeaseCancellationAndPendingDebt|LateRetireKeepsOriginalWaitDebt)$")
	command.Dir = "../.."
	command.Env = append(os.Environ(), "GOTOOLCHAIN=local", "GOMAXPROCS=2")
	raw, err := command.CombinedOutput()
	t.Log(string(raw))
	if err != nil || !strings.Contains(string(raw), "--- PASS: TestAccountEngineUnmintedLifecycleRejected") || strings.Contains(string(raw), "--- SKIP:") {
		t.Fatalf("original typed owner cleanup lifecycle: %v", err)
	}
}

func runAccountProofGenuineChannel(t *testing.T, pattern, marker string) {
	t.Helper()
	if runtime.GOOS != "darwin" {
		t.Skip("actual private C++ account channel build currently macOS")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	sdk := "/Volumes/西部数据/YNX-large-work/wallet-auth-owned-ci-20261026/sdk49-mobile-genuine-ledger-receipt-contract-20261107/core-paired-host-contract-successor/source"
	binary := filepath.Join(t.TempDir(), "public-account-channel")
	args := []string{"-std=c++17", "-Wall", "-Wextra", "-Werror", "-Wno-deprecated-declarations", "-fsanitize=address,undefined", "-fno-omit-frame-pointer", "-pthread", "-I" + sdk}
	for _, source := range []string{"current4_launch_private.cpp", "account_proof_channel_private.cpp", "account_proof_channel_private_test.cpp"} {
		args = append(args, filepath.Join(root, "apps/network/qa", source))
	}
	args = append(args, "-lproc", "-o", binary)
	if raw, err := exec.CommandContext(ctx, "/usr/bin/clang++", args...).CombinedOutput(); err != nil {
		t.Fatalf("actual account channel C++ compile: %v %s", err, raw)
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
	command := exec.CommandContext(ctx, filepath.Join(runtime.GOROOT(), "bin/go"), "test", "-mod=readonly", "-race", "-p", "1", "-count=1", "-v", "./apps/network/internal/current4transport", "-run", pattern)
	command.Dir = root
	command.Env = append(os.Environ(), "GOTOOLCHAIN=local", "GOMAXPROCS=2", "YNX_ACCOUNT_MOTHER_FIXTURE="+binary, "YNX_ACCOUNT_MOTHER_SHA256="+hex.EncodeToString(pin[:]))
	raw, err = command.CombinedOutput()
	t.Log(string(raw))
	if err != nil || !strings.Contains(string(raw), "--- PASS: TestCurrent4AccountLaunchMotherInterop") || !strings.Contains(string(raw), marker) || strings.Contains(string(raw), "--- SKIP:") {
		t.Fatalf("actual genuine account channel interop: %v", err)
	}
}
