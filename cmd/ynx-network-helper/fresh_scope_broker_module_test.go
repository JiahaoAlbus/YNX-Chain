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

func TestNetworkFreshScopeBrokerModule(t *testing.T) {
	runNetworkFreshScopeBrokerModule(t, "^TestFreshScopeBrokerCPPInterop$/(fresh-sequential|stop-active|fresh-retain-zero)$")
}

func TestNetworkFreshScopeBrokerRecoveryModule(t *testing.T) {
	runNetworkFreshScopeBrokerModule(t, "^TestFreshScopeBrokerCPPInterop$/(fresh-ack-loss|fresh-ack-late|fresh-ack-partial)$")
}

func runNetworkFreshScopeBrokerModule(t *testing.T, selector string) {
	t.Helper()
	if runtime.GOOS != "darwin" {
		t.Skip("actual fresh Native broker currently macOS")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 240*time.Second)
	defer cancel()
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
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

	coreBase := os.Getenv("YNX_FRESH_SCOPE_CORE_BASE")
	if coreBase == "" {
		coreBase = "/Volumes/西部数据/YNX-large-work/protocol/source-parent-fd41-nd45icyc/source"
	}
	if !filepath.IsAbs(coreBase) {
		t.Fatal("original Core source base must be absolute")
	}
	if _, e := os.Stat(filepath.Join(coreBase, "go.mod")); os.IsNotExist(e) {
		if os.Getenv("YNX_NETWORK_REQUIRE_NORMAL_NATIVE_INPUTS") == "1" {
			t.Fatal("NOT_SUPPLIED original Core frozen source")
		}
		t.Skip("NOT_SUPPLIED original Core frozen source; qualified job must provide YNX_FRESH_SCOPE_CORE_BASE and require inputs")
	} else if e != nil {
		t.Fatal(e)
	}
	dir := t.TempDir()
	binary := filepath.Join(dir, "PUBLIC-fresh-scope-native")
	args := []string{"-std=c++17", "-Wall", "-Wextra", "-Werror", "-Wno-unused-function", "-Wno-deprecated-declarations", "-fsanitize=address,undefined", "-fno-omit-frame-pointer", "-pthread", "-DYNX_NETWORK_QUALIFIED_NORMAL_NATIVE_HOST", "-DYNX_NETWORK_FRESH_SCOPE_BROKER", "-I" + auth, "-I" + child, "-I" + sdk}
	for _, name := range []string{"current4_launch_private.cpp", "account_proof_channel_private.cpp", "account_source_acquisition_private.cpp", "normal_native_backend_private.cpp", "fresh_scope_broker_private.cpp", "fresh_scope_broker_private_test.cpp"} {
		args = append(args, filepath.Join(root, "apps/network/qa", name))
	}
	args = append(args, "-lproc", "-o", binary)
	if raw, e := exec.CommandContext(ctx, "/usr/bin/clang++", args...).CombinedOutput(); e != nil {
		t.Fatalf("actual fresh-scope CPP source compile: %v %s", e, raw)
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
	command := exec.CommandContext(ctx, filepath.Join(runtime.GOROOT(), "bin/go"), "test", "-mod=readonly", "-p", "1", "-race", "-count=1", "-v", "./apps/network/internal/current4transport", "-run", selector)
	command.Dir = root
	command.Env = append(os.Environ(), "GOTOOLCHAIN=local", "GOMAXPROCS=2", "YNX_FRESH_SCOPE_FIXTURE="+binary, "YNX_FRESH_SCOPE_PIN="+hex.EncodeToString(pin[:]), "YNX_FRESH_SCOPE_CORE_BASE="+coreBase)
	raw, e = command.CombinedOutput()
	t.Log(string(raw))
	if e != nil || !strings.Contains(string(raw), "--- PASS: TestFreshScopeBrokerCPPInterop") || !strings.Contains(string(raw), "PUBLIC_FRESH_BROKER_") || strings.Contains(string(raw), "--- SKIP:") {
		t.Fatalf("actual fresh native/Core broker flow: %v", e)
	}
}
