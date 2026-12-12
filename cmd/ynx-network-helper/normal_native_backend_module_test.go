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

func TestNetworkNormalNativeBackendModule(t *testing.T) {
	runNormalNativeBackend(t, "^TestNormalNativeBackendInterop$")
}

func TestNetworkNormalNativeRetirementModule(t *testing.T) {
	runNormalNativeBackend(t, "^TestNormalNativeBackendInterop$/(profile-retire|auth-retire)$")
}

func TestNetworkNormalNativePendingEntryModule(t *testing.T) {
	runNormalNativeBackend(t, "^TestNormalNativeBackendInterop$/main-pending$")
}

func runNormalNativeBackend(t *testing.T, pattern string) {
	t.Helper()
	if runtime.GOOS != "darwin" {
		t.Skip("actual qualified private Native startup currently macOS")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	auth := "/Volumes/西部数据/YNX-large-work/auth-owned-r258/mobile-registered-custody-source-successor/qualified-original-successor/registered-receipt-successor/native-directory-matching-r2/final-r2/source"
	child := "/Volumes/西部数据/YNX-large-work/auth-owned-r258/mobile-registered-custody-source-successor/qualified-original-successor/account-host-source-binding-successor/final-host-binding-nSKWAw/source"
	sdk := "/Volumes/西部数据/YNX-large-work/wallet-auth-owned-ci-20261026/sdk49-mobile-genuine-ledger-receipt-contract-20261107/core-paired-host-contract-successor/source"
	if v := os.Getenv("YNX_NETWORK_AUTH_RECEIPT_SOURCE_DIR"); v != "" {
		auth = v
	}
	if v := os.Getenv("YNX_NETWORK_NATIVE_CHILD_SOURCE_DIR"); v != "" {
		child = v
	}
	if v := os.Getenv("YNX_NETWORK_SDK_ACCOUNT_SOURCE_DIR"); v != "" {
		sdk = v
	}
	for _, input := range []struct{ dir, name, pin string }{
		{auth, "MobileLedgerProofBackendPrivate.hpp", "e2f28038827ea7738e248ab42cdd2bbc3a724709f251f2f4e9efe0b6676270ce"},
		{auth, "MobileAccountProofHostBindingPrivate.hpp", "4ad7133d092779a8de735a1e97afa48910513a6d1f114ca2f5e79c0a853bc083"},
		{child, "OriginalAccountPurposeChildPrivate.hpp", "db36a322bd5280db686806e6df5a4fb15e45e32154fbf10b61d11ef1b9ec8d7d"},
		{sdk, "MobileAccountProofHostPortPrivate.hpp", "8aa0a0bf28ecfc139fc6a6c637abe4e6e38730cc97c1a9f1dfc70cc2ca9823a4"},
		{sdk, "MobileAccountProofWireDATA.hpp", "786c9b56aa445e82d0ffbc64e949272cb99692a674341e036199bccbe2b564fe"},
	} {
		if !filepath.IsAbs(input.dir) {
			t.Fatal("original supplier source directory must be absolute")
		}
		raw, e := os.ReadFile(filepath.Join(input.dir, input.name))
		if os.IsNotExist(e) {
			if os.Getenv("YNX_NETWORK_REQUIRE_NORMAL_NATIVE_INPUTS") == "1" {
				t.Fatalf("NOT_SUPPLIED original frozen header %s", input.name)
			}
			t.Skipf("NOT_SUPPLIED original frozen header %s; qualified job must provide supplier directories and YNX_NETWORK_REQUIRE_NORMAL_NATIVE_INPUTS=1", input.name)
		}
		if e != nil {
			t.Fatal(e)
		}
		sum := sha256.Sum256(raw)
		if hex.EncodeToString(sum[:]) != input.pin {
			t.Fatalf("original supplier header pin mismatch: %s", input.name)
		}
	}
	common := []string{"-std=c++17", "-Wall", "-Wextra", "-Werror", "-Wno-unused-function", "-Wno-deprecated-declarations", "-fsanitize=address,undefined", "-fno-omit-frame-pointer", "-pthread", "-I" + auth}
	legacy := append([]string(nil), common...)
	for _, name := range []string{"current4_launch_private.cpp", "account_proof_channel_private.cpp", "normal_native_backend_private.cpp", "normal_native_host_main.cpp"} {
		legacy = append(legacy, filepath.Join(root, "apps/network/qa", name))
	}
	unqualified := filepath.Join(dir, "default-no-qualification")
	legacy = append(legacy, "-lproc", "-o", unqualified)
	if raw, e := exec.CommandContext(ctx, "/usr/bin/clang++", legacy...).CombinedOutput(); e != nil {
		t.Fatalf("unqualified normal entry no Auth link: %v %s", e, raw)
	}
	closed := exec.CommandContext(ctx, unqualified)
	closed.Stdin = strings.NewReader("PUBLIC_NOT_A_QUALIFIED_PROFILE")
	if raw, e := closed.CombinedOutput(); e == nil || closed.ProcessState == nil || closed.ProcessState.ExitCode() != 78 {
		t.Fatalf("unqualified entry must exit78 without capture: %v %s", e, raw)
	}
	args := append([]string(nil), common...)
	args = append(args, "-DYNX_NETWORK_QUALIFIED_NORMAL_NATIVE_HOST", "-I"+child, "-I"+sdk)
	entryObject := filepath.Join(dir, "actual-normal-entry.o")
	entryArgs := append([]string(nil), args...)
	entryArgs = append(entryArgs, "-Dmain=ynxPublicOriginalHostMain", "-c", filepath.Join(root, "apps/network/qa/normal_native_host_main.cpp"), "-o", entryObject)
	if raw, e := exec.CommandContext(ctx, "/usr/bin/clang++", entryArgs...).CombinedOutput(); e != nil {
		t.Fatalf("actual entry policy object: %v %s", e, raw)
	}
	for _, name := range []string{"current4_launch_private.cpp", "account_proof_channel_private.cpp", "account_source_acquisition_private.cpp", "normal_native_backend_private.cpp", "normal_native_backend_private_test.cpp"} {
		args = append(args, filepath.Join(root, "apps/network/qa", name))
	}
	binary := filepath.Join(dir, "PUBLIC-normal-backend")
	args = append(args, entryObject, "-lproc", "-o", binary)
	if raw, e := exec.CommandContext(ctx, "/usr/bin/clang++", args...).CombinedOutput(); e != nil {
		t.Fatalf("actual startup/typedloan compile: %v %s", e, raw)
	}
	raw, e := os.ReadFile(binary)
	if e != nil {
		t.Fatal(e)
	}
	pin := sha256.Sum256(raw)
	binary, e = filepath.EvalSymlinks(binary)
	if e != nil {
		t.Fatal(e)
	}
	command := exec.CommandContext(ctx, filepath.Join(runtime.GOROOT(), "bin/go"), "test", "-mod=readonly", "-p", "1", "-race", "-count=1", "-v", "./apps/network/internal/current4transport", "-run", pattern)
	command.Dir = root
	command.Env = append(os.Environ(), "GOTOOLCHAIN=local", "GOMAXPROCS=2", "YNX_NORMAL_NATIVE_FIXTURE="+binary, "YNX_NORMAL_NATIVE_PIN="+hex.EncodeToString(pin[:]))
	raw, e = command.CombinedOutput()
	t.Log(string(raw))
	if e != nil || !strings.Contains(string(raw), "--- PASS: TestNormalNativeBackendInterop") || !strings.Contains(string(raw), "PUBLIC_NORMAL_STARTUP_ONCE_SOURCE_PARTIAL_TYPED_SETTLE_PENDING_CUSTODY_NOT_ROOT") || strings.Contains(string(raw), "--- SKIP:") {
		t.Fatalf("actual startup normal borrowed holder: %v", e)
	}
}
