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

func TestNetworkNormalNativeAccountRuntimeModule(t *testing.T) {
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

	dir := t.TempDir()
	binary := filepath.Join(dir, "PUBLIC-normal-account-runtime")
	nativeRoot := os.Getenv("YNX_NETWORK_NATIVE_ACCOUNT_READER_ROOT")
	if nativeRoot == "" {
		nativeRoot = "/Volumes/西部数据/YNX-large-work/wallet-pq-native-v01-20261025/evidence/native-account-purpose-reader-lifetime-final-20261107-QGizr9"
	}
	if !filepath.IsAbs(nativeRoot) {
		t.Fatal("original Native reader root must be absolute")
	}
	for _, item := range []struct{ name, pin string }{
		{"HANDOFF.json", "9637b07f3e47f313baa823be9768487354fa64d950c5c7bb5afc9f7226308d70"},
		{"module/native/account-proof/NativeAccountProofReader.cpp", "d7f52eff81699d8997fea5bda107531ea9d74258a93f7bd754ab983afbccc953"},
		{"module/native/account-proof/NativeAccountPurposeChild.cpp", "92c0678a91a5dfcf767cb65bf0d062e8bb2e6e2e9c90e22ee631266471a45c33"},
		{"module/native/account-proof/NativeAccountPurposeChild.h", "51a3670e1a4257d353e0df0658e95459a33121867b9ddaa18a94cd2765cf2db2"},
	} {
		raw, e := os.ReadFile(filepath.Join(nativeRoot, item.name))
		if os.IsNotExist(e) {
			if os.Getenv("YNX_NETWORK_REQUIRE_NORMAL_NATIVE_INPUTS") == "1" {
				t.Fatalf("NOT_SUPPLIED actual Native reader %s", item.name)
			}
			t.Skipf("NOT_SUPPLIED actual Native reader %s", item.name)
		}
		if e != nil {
			t.Fatal(e)
		}
		sum := sha256.Sum256(raw)
		if hex.EncodeToString(sum[:]) != item.pin {
			t.Fatalf("actual Native reader pin mismatch %s", item.name)
		}
	}
	for _, name := range []string{"NativeAccountPurposeChild.cpp", "NativeAccountProofReader.cpp"} {
		compile := []string{"-std=c++17", "-Wall", "-Wextra", "-Werror", "-Wno-deprecated-declarations", "-DYNX_NETWORK_QUALIFIED_NORMAL_NATIVE_HOST", "-DYNX_NETWORK_FRESH_SCOPE_BROKER", "-I" + auth, "-I" + child, "-I" + sdk, "-I" + filepath.Join(root, "apps/network/qa"), "-c", filepath.Join(nativeRoot, "module/native/account-proof", name), "-o", filepath.Join(dir, name+".o")}
		if raw, e := exec.CommandContext(ctx, "/usr/bin/clang++", compile...).CombinedOutput(); e != nil {
			t.Fatalf("actual Native body current-header object compile %s %v %s", name, e, raw)
		}
	}

	args := []string{"-std=c++17", "-Wall", "-Wextra", "-Werror", "-Wno-unused-function", "-Wno-deprecated-declarations", "-fsanitize=address,undefined", "-fno-omit-frame-pointer", "-pthread", "-DYNX_NETWORK_QUALIFIED_NORMAL_NATIVE_HOST", "-DYNX_NETWORK_FRESH_SCOPE_BROKER", "-I" + auth, "-I" + child, "-I" + sdk}
	for _, name := range []string{"current4_launch_private.cpp", "account_proof_channel_private.cpp", "account_source_acquisition_private.cpp", "normal_native_backend_private.cpp", "fresh_scope_broker_private.cpp", "normal_native_account_runtime_private.cpp", "normal_native_account_runtime_test.cpp"} {
		args = append(args, filepath.Join(root, "apps/network/qa", name))
	}
	args = append(args, "-DYNX_PUBLIC_RUNTIME_RECEIPT_BOUNDARY", "-lproc", "-Wl,-dead_strip", "-o", binary)
	if raw, e := exec.CommandContext(ctx, "/usr/bin/clang++", args...).CombinedOutput(); e != nil {
		t.Fatalf("actual new runtime CPP source compile: %v %s", e, raw)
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
	command := exec.CommandContext(ctx, filepath.Join(runtime.GOROOT(), "bin/go"), "test", "-mod=readonly", "-p", "1", "-race", "-count=1", "-v", "./apps/network/internal/current4transport", "-run", "^TestNormalNativeAccountRuntimeInterop$/^public-(notready|unknown)$")
	command.Dir = root
	command.Env = append(os.Environ(), "GOTOOLCHAIN=local", "GOMAXPROCS=2", "YNX_NORMAL_ACCOUNT_RUNTIME_FIXTURE="+binary, "YNX_NORMAL_ACCOUNT_RUNTIME_PIN="+hex.EncodeToString(pin[:]))
	raw, e = command.CombinedOutput()
	t.Log(string(raw))
	if e != nil || !strings.Contains(string(raw), "--- PASS: TestNormalNativeAccountRuntimeInterop") || !strings.Contains(string(raw), "PUBLIC_NORMAL_ACCOUNT_RUNTIME_") || strings.Contains(string(raw), "--- SKIP:") {
		t.Fatalf("actual new normal runtime PUBLIC receipt controls: %v", e)
	}
}
