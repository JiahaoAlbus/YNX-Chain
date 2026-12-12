package main_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// Explicit test-only Core source composition. It never modifies the original
// Core checkout, runs Node.Start, or qualifies a normal Source/Wallet runtime.
func TestNetworkSourceParentOriginalCoreCleanup(t *testing.T) {
	runSourceParentCoreCandidate(t, "account_wire_cleanup_test.go.core", "TestPQAccountSourceCancelPreservesOriginalCleanupPUBLIC")
}

func TestNetworkSourceParentStableCoreScopeContinuity(t *testing.T) {
	runSourceParentCoreCandidate(t, "stable_host_scope_test.go.core", "TestPQProtectedSourceParentStableHostScopesPUBLIC")
}

func TestNetworkSourceParentNormalStartup(t *testing.T) {
	runSourceParentCoreCandidate(t, "normal_startup_test.go.core", "TestPQOriginalSourceNormalStartupPUBLIC")
}

func runSourceParentCoreCandidate(t *testing.T, testFile, target string) {
	t.Helper()
	base := os.Getenv("YNX_SOURCE_PARENT_STABLE_CORE_BASE")
	if base == "" {
		base = os.Getenv("YNX_SOURCE_PARENT_CORE_BASE")
	}
	if base == "" {
		t.Skip("matching original stable-host frozen Core source not supplied to this CI job")
	}
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("original Core Unix account transport only")
	}
	if !filepath.IsAbs(base) {
		t.Fatal("absolute original frozen source required")
	}
	digest := func(raw []byte) string { sum := sha256.Sum256(raw); return hex.EncodeToString(sum[:]) }
	read := func(p string) []byte {
		raw, e := os.ReadFile(p)
		if e != nil {
			t.Fatal(e)
		}
		return raw
	}
	h := filepath.Join(filepath.Dir(base), "HANDOFF.json")
	if digest(read(h)) != "7ec7fe54a1328f42c444fbb854b4cd31449a4e9b268e3f26139a3557b435789c" {
		t.Fatal("matching stable Core handoff pin mismatch (old c943 source retained in its immutable snapshot)")
	}
	wire := filepath.Join(base, "internal/consensus/pq_committed_account_wire.go")
	before := read(wire)
	if digest(before) != "5d0ff2a6c2661e31a1fddebffa5e917f411e4257005d9a96038f351efbbfb405" {
		t.Fatal("original Core wire pin mismatch")
	}
	callee := filepath.Join(base, "internal/consensus/pq_observer_account_launch.go")
	if digest(read(callee)) != "dec7cae81aa9b7e3f346101412754dc2c521dbebc6440baca3045ee2f9f7ade7" {
		t.Fatal("original Core actual owning callee pin mismatch")
	}
	if digest(read(filepath.Join(base, "internal/consensus/pq_observer_account_host.go"))) != "9eee2b788980d4cdd60b4da4f397ae77b7488714531d24d03e9a895671b1f23e" {
		t.Fatal("stable original Core host pin mismatch")
	}
	cwd, e := os.Getwd()
	if e != nil {
		t.Fatal(e)
	}
	root := filepath.Clean(filepath.Join(cwd, "../.."))
	own := filepath.Join(root, "apps/network/internal/current4transport/sourceparent")
	candidate := filepath.Join(t.TempDir(), "TEST_ONLY_CORE_SOURCE_CANDIDATE")
	if e = os.Mkdir(candidate, 0700); e != nil {
		t.Fatal(e)
	}
	names, e := os.ReadDir(base)
	if e != nil {
		t.Fatal(e)
	}
	for _, v := range names {
		if v.Name() == "apps" {
			t.Fatal("unexpected baseline apps subtree; do not merge unknown source")
		}
		if e = os.Symlink(filepath.Join(base, v.Name()), filepath.Join(candidate, v.Name())); e != nil {
			t.Fatal(e)
		}
	}
	local := filepath.Join(candidate, "apps/network/localipc")
	if e = os.MkdirAll(local, 0700); e != nil {
		t.Fatal(e)
	}
	for _, n := range []string{"resource_identity.go", "resource_identity_darwin.go", "resource_identity_linux.go", "resource_identity_other.go"} {
		if e = os.WriteFile(filepath.Join(local, n), read(filepath.Join(root, "apps/network/localipc", n)), 0600); e != nil {
			t.Fatal(e)
		}
	}
	replacements := map[string]string{}
	for _, n := range []string{"context.go", "bootstrap.go", "peer_darwin.go", "peer_linux.go", "peer_other.go"} {
		replacements[filepath.Join(candidate, "internal/consensus", "p09_source_parent_"+n)] = filepath.Join(own, n)
	}
	replacements[filepath.Join(candidate, "internal/consensus/p09_source_parent_observer_bridge.go")] = filepath.Join(own, "observer_account_bridge.go.core")
	if testFile == "normal_startup_test.go.core" {
		replacements[filepath.Join(candidate, "internal/consensus/p09_source_parent_normal_startup.go")] = filepath.Join(own, "normal_startup.go.core")
		if digest(read(filepath.Join(base, "cmd/ynx-comet/observer.go"))) != "6bf755bb7cf76058f33ef98c88b49250c3d5329c0907b65489126fb46f163f6d" {
			t.Fatal("original normal observer command pin mismatch")
		}
		replacements[filepath.Join(candidate, "cmd/ynx-comet/observer.go")] = filepath.Join(own, "normal_observer_startup.go.core")
	}
	replacements[filepath.Join(candidate, "internal/consensus/p09_source_parent_cleanup_test.go")] = filepath.Join(own, testFile)
	old := []byte("\tcallbackDone := make(chan struct{})\n\tstop := context.AfterFunc(w.ctx, func() { defer close(callbackDone); _ = w.conn.Close() })")
	if bytes.Count(before, old) != 1 {
		t.Fatal("original Source cancel callback changed")
	}
	after := bytes.Replace(before, old, []byte("\t// Source context cancels productive work; the same SDK97 channel keeps cleanup.\n\t// Only the explicit transport owner closes conn and drains this worker."), 1)
	old = []byte("\t\tif !stop() {\n\t\t\t<-callbackDone\n\t\t}\n")
	if bytes.Count(after, old) != 1 {
		t.Fatal("original callback drain changed")
	}
	after = bytes.Replace(after, old, nil, 1)
	patched := filepath.Join(filepath.Dir(candidate), "pq_committed_account_wire.go")
	if e = os.WriteFile(patched, after, 0600); e != nil {
		t.Fatal(e)
	}
	replacements[filepath.Join(candidate, "internal/consensus/pq_committed_account_wire.go")] = patched
	raw, e := json.Marshal(map[string]any{"Replace": replacements})
	if e != nil {
		t.Fatal(e)
	}
	overlay := filepath.Join(filepath.Dir(candidate), "overlay.json")
	if e = os.WriteFile(overlay, raw, 0600); e != nil {
		t.Fatal(e)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 240*time.Second)
	defer cancel()
	compileOnly := testFile == "normal_startup_test.go.core" && os.Getenv("YNX_SOURCE_PARENT_CALLER_COMPILE_ONLY") == "1"
	args := []string{"test", "-mod=readonly", "-overlay=" + overlay, "-json", "-p", "1", "-count=1", "-timeout=120s", "-tags=ynx_public_trace_testsupport", "-run=^" + target + "$", "./internal/consensus"}
	if testFile == "normal_startup_test.go.core" {
		args = append(args, "./cmd/ynx-comet")
	}
	if compileOnly {
		args = []string{"test", "-mod=readonly", "-overlay=" + overlay, "-json", "-p", "1", "-count=1", "-timeout=120s", "-tags=ynx_public_trace_testsupport", "-run=^$", "./cmd/ynx-comet"}
	}
	cmd := exec.CommandContext(ctx, filepath.Join(runtime.GOROOT(), "bin/go"), args...)
	cmd.Dir = candidate
	cmd.Env = append(os.Environ(), "GOTOOLCHAIN=local", "GOMAXPROCS=2", "GOMEMLIMIT=1536MiB", "YNX_PUBLIC_REGISTERED_OBSERVER_TRACE="+filepath.Join(base, "scripts/loadtest/fixtures/finalize-1b-public"))
	out, e := cmd.CombinedOutput()
	t.Log(string(out))
	if e != nil || (!compileOnly && !strings.Contains(string(out), `"Action":"pass","Package":"github.com/JiahaoAlbus/YNX-Chain/internal/consensus","Test":"`+target+`"`)) {
		t.Fatal("original actual-App stable-source candidate", e)
	}
	if digest(read(wire)) != digest(before) {
		t.Fatal("original Core source changed")
	}
	if compileOnly {
		t.Log("ACTUAL_NORMAL_OBSERVER_CALLER_COMPILED_ONLY; zero tests/NodeStart=false; earlier same-source actual Core startup target evidence retained")
	} else {
		t.Log("TEST_ONLY_SOURCE_CANDIDATE actual stable Node/App and per-Source scopes; original SDK97 cleanup; NodeStart=false RootAdmission=false SourceAdmission=false")
	}
}
