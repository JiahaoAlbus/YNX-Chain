package main_test

import (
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

func TestNetworkSourceParentRealProcessGuard(t *testing.T) {
	base := os.Getenv("YNX_SOURCE_PARENT_GUARDED_CORE_BASE")
	if base == "" {
		t.Skip("actual guarded Core7eba source not supplied")
	}
	read := func(p string) []byte {
		b, e := os.ReadFile(p)
		if e != nil {
			t.Fatal(e)
		}
		return b
	}
	digest := func(b []byte) string { v := sha256.Sum256(b); return hex.EncodeToString(v[:]) }
	for p, pin := range map[string]string{
		filepath.Join(filepath.Dir(base), "HANDOFF.json"):                      "99b2ec22b90fcac4f3025af3736c3c982f9fc7d49ba2fc4ac69c4d7a87e630f0",
		filepath.Join(base, "internal/consensus/pq_committed_account_wire.go"): "7eda4fa6704c3e504e9289a140089df7330936bd5a4590b592a9b0fa086e41b1",
		filepath.Join(base, "internal/consensus/pq_source_parent_context.go"):  "45f1904276943bb9fe2547b95e1305c34f1902e1ad720507c2f69d3819e20c3c",
	} {
		if digest(read(p)) != pin {
			t.Fatal("original guarded Core source pin mismatch", p)
		}
	}
	cwd, e := os.Getwd()
	if e != nil {
		t.Fatal(e)
	}
	root := filepath.Clean(filepath.Join(cwd, "../.."))
	own := filepath.Join(root, "apps/network/internal/current4transport/sourceparent")
	callerOrder := os.Getenv("YNX_SOURCE_PARENT_CALLER_ORDER") == "1"
	target := "TestPQNormalStartupSeparateProcessAndScopePUBLIC"
	testFile := "normal_lifetime_test.go.core"
	if callerOrder {
		target = "TestPQNormalCallerSealNodeStopThenBoundedJoinPUBLIC"
		testFile = "normal_caller_shutdown_test.go.core"
	}
	startup := filepath.Join(own, "normal_startup.go.core")
	if os.Getenv("YNX_SOURCE_PARENT_REPRO_OLD_STARTUP") == "1" {
		startup = "/Volumes/西部数据/current4-transport-20261107/evidence/normal-startup-v3/source/apps/network/internal/current4transport/sourceparent/normal_startup.go.core"
		if digest(read(startup)) != "bb9f8232b6a1116ea2caf5001d2f8b2a88387e46c3da0618060acf194662df0b" {
			t.Log("Original old startup SHA", digest(read(startup)))
		}
	}
	overlay := map[string]string{
		filepath.Join(base, "internal/consensus/pq_source_parent_context.go"):         filepath.Join(own, "normal_lifetime_context.go.core"),
		filepath.Join(base, "internal/consensus/pq_source_parent_bootstrap.go"):       filepath.Join(own, "normal_lifetime_bootstrap.go.core"),
		filepath.Join(base, "internal/consensus/p09_normal_startup.go"):               startup,
		filepath.Join(base, "internal/consensus/p09_normal_startup_lifetime_test.go"): filepath.Join(own, testFile),
	}
	if callerOrder {
		overlay[filepath.Join(base, "cmd/ynx-comet/observer.go")] = filepath.Join(own, "normal_observer_startup.go.core")
	}
	raw, e := json.Marshal(map[string]any{"Replace": overlay})
	if e != nil {
		t.Fatal(e)
	}
	file := filepath.Join(t.TempDir(), "explicit-guarded-core-overlay.json")
	if e = os.WriteFile(file, raw, 0600); e != nil {
		t.Fatal(e)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 240*time.Second)
	defer cancel()
	args := []string{"test", "-mod=readonly", "-overlay=" + file, "-json", "-p", "1", "-count=1", "-timeout=120s", "-tags=ynx_public_trace_testsupport", "-run=^" + target + "$", "./internal/consensus"}
	if callerOrder {
		args = append(args, "./cmd/ynx-comet")
	}
	cmd := exec.CommandContext(ctx, filepath.Join(runtime.GOROOT(), "bin/go"), args...)
	cmd.Dir = base
	cmd.Env = append(os.Environ(), "GOTOOLCHAIN=local", "GOMAXPROCS=2", "GOMEMLIMIT=1536MiB", "YNX_PUBLIC_REGISTERED_OBSERVER_TRACE="+filepath.Join(base, "scripts/loadtest/fixtures/finalize-1b-public"))
	out, e := cmd.CombinedOutput()
	t.Log(string(out))
	if e != nil || !strings.Contains(string(out), `"Action":"pass","Package":"github.com/JiahaoAlbus/YNX-Chain/internal/consensus","Test":"`+target+`"`) {
		t.Fatal("real guarded Core optional Source/process lifetime", e)
	}
	if digest(read(filepath.Join(base, "internal/consensus/pq_committed_account_wire.go"))) != "7eda4fa6704c3e504e9289a140089df7330936bd5a4590b592a9b0fa086e41b1" {
		t.Fatal("guarded original wire changed")
	}
}
