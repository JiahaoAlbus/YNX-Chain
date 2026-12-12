//go:build darwin || linux

package current4transport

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
	"testing"
	"time"
)

// Builds only the new test child from fixed original Core source plus explicit
// private adoption overlay. It is not a new helper/app/release executable.
func buildFreshOriginalCoreChild(t *testing.T) (string, string, string) {
	t.Helper()
	base := os.Getenv("YNX_FRESH_SCOPE_CORE_BASE")
	if base == "" {
		t.Skip("original guarded Core source not supplied to new interop fixture")
	}
	read := func(p string) []byte {
		b, e := os.ReadFile(p)
		if e != nil {
			t.Fatal(e)
		}
		return b
	}
	hash := func(b []byte) string { v := sha256.Sum256(b); return hex.EncodeToString(v[:]) }
	for p, pin := range map[string]string{
		filepath.Join(filepath.Dir(base), "HANDOFF.json"):                      "99b2ec22b90fcac4f3025af3736c3c982f9fc7d49ba2fc4ac69c4d7a87e630f0",
		filepath.Join(base, "internal/consensus/pq_committed_account_wire.go"): "7eda4fa6704c3e504e9289a140089df7330936bd5a4590b592a9b0fa086e41b1",
	} {
		if hash(read(p)) != pin {
			t.Fatal("original actual Core source differs", p)
		}
	}
	cwd, e := os.Getwd()
	if e != nil {
		t.Fatal(e)
	}
	root := filepath.Clean(filepath.Join(cwd, "../../../.."))
	own := filepath.Join(root, "apps/network/internal/current4transport/sourceparent")
	replacements := map[string]string{
		filepath.Join(base, "internal/consensus/pq_source_parent_context.go"):   filepath.Join(own, "normal_lifetime_context.go.core"),
		filepath.Join(base, "internal/consensus/pq_source_parent_bootstrap.go"): filepath.Join(own, "normal_lifetime_bootstrap.go.core"),
	}
	for _, n := range []string{"fresh_scope_capture.go.core", "fresh_scope_wire.go.core", "fresh_scope_broker.go.core", "fresh_scope_child_test.go.core", "fresh_scope_fault_test.go.core"} {
		target := n[:len(n)-len(".core")]
		replacements[filepath.Join(base, "internal/consensus/p09_"+target)] = filepath.Join(own, n)
	}
	dir := canonicalTemp(t)
	// Explicit TEST-ONLY replacement, product broker source has no fault hook.
	brokerSource := read(filepath.Join(own, "fresh_scope_broker.go.core"))
	needle := []byte("return writePQFreshResult(b.conn, b.original.original.generation, id, status, f, reason)")
	if bytes.Count(brokerSource, needle) != 1 {
		t.Fatal("actual product result callpoint changed")
	}
	brokerSource = bytes.Replace(brokerSource, needle, []byte("return writePUBLICFreshFaultResult(b.conn, b.original.original.generation, id, status, f, reason)"), 1)
	faultReceiver := filepath.Join(dir, "TEST_ONLY_fault_receiver.go")
	if e = os.WriteFile(faultReceiver, brokerSource, 0600); e != nil {
		t.Fatal(e)
	}
	replacements[filepath.Join(base, "internal/consensus/p09_fresh_scope_broker.go")] = faultReceiver
	overlay := filepath.Join(dir, "TEST_ONLY_ACTUAL_CORE_overlay.json")
	raw, e := json.Marshal(map[string]any{"Replace": replacements})
	if e != nil {
		t.Fatal(e)
	}
	if e = os.WriteFile(overlay, raw, 0600); e != nil {
		t.Fatal(e)
	}
	executable := filepath.Join(dir, "PUBLIC-original-core.test")
	ctx, cancel := context.WithTimeout(context.Background(), 180*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, filepath.Join(runtime.GOROOT(), "bin/go"), "test", "-mod=readonly", "-overlay="+overlay, "-p", "1", "-c", "-tags=ynx_public_trace_testsupport", "-o", executable, "./internal/consensus")
	command.Dir = base
	command.Env = append(os.Environ(), "GOTOOLCHAIN=local", "GOMAXPROCS=2", "GOMEMLIMIT=1536MiB")
	out, e := command.CombinedOutput()
	t.Log(string(out))
	if e != nil {
		t.Fatal("new actual original Core child fixture compile", e)
	}
	executable, e = filepath.EvalSymlinks(executable)
	if e != nil {
		t.Fatal(e)
	}
	return executable, hash(read(executable)), filepath.Join(base, "scripts/loadtest/fixtures/finalize-1b-public")
}

func TestFreshScopeOriginalCoreCompileOnly(t *testing.T) {
	image, pin, _ := buildFreshOriginalCoreChild(t)
	t.Log("compiled actual guarded Core private receiver only", image, pin, "no Node.Start/Root/Source runtime claimed")
}
