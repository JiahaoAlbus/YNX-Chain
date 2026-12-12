//go:build darwin || linux

package current4transport

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/accountengine"
)

// Actual Native fresh pair/Source fixture -> actual original Core App/stable
// host/SDK97 worker. PUBLIC Source/profile boundary, no actual Root admission.
func TestFreshScopeBrokerCPPInterop(t *testing.T) {
	fixture, pin := os.Getenv("YNX_FRESH_SCOPE_FIXTURE"), os.Getenv("YNX_FRESH_SCOPE_PIN")
	if fixture == "" || pin == "" {
		t.Skip("actual new CPP broker fixture supplied by narrow original wrapper")
	}
	nativeRaw, e := os.ReadFile(fixture)
	if e != nil {
		t.Fatal(e)
	}
	n := sha256.Sum256(nativeRaw)
	if hex.EncodeToString(n[:]) != pin {
		t.Fatal("independent new CPP fixture pin changed")
	}
	coreImage, corePin, trace := buildFreshOriginalCoreChild(t)
	_, parentPin := testImage(t)
	for _, mode := range []string{"fresh-sequential", "stop-active", "fresh-retain-zero", "fresh-ack-loss", "fresh-ack-late", "fresh-ack-partial"} {
		passed := t.Run(mode, func(t *testing.T) {
			core := exec.Command(coreImage, "-test.run=^TestFreshScopeOriginalCoreChild$", "-test.v", "--", parentPin, corePin, pin)
			core.Dir = canonicalTemp(t)
			coreTemp := filepath.Join(core.Dir, "core-tmp")
			if e = os.Mkdir(coreTemp, 0700); e != nil {
				t.Fatal(e)
			}
			core.Env = []string{"GOMAXPROCS=2", "YNX_FRESH_SCOPE_CORE_CHILD=1", "YNX_PUBLIC_REGISTERED_OBSERVER_TRACE=" + trace, "TMPDIR=" + coreTemp, "GOTMPDIR=" + coreTemp, "YNX_FRESH_SCOPE_TEST_MODE=" + mode}
			native := exec.Command(fixture, "native", parentPin, corePin, pin, mode)
			native.Env = []string{"ASAN_OPTIONS=halt_on_error=1", "UBSAN_OPTIONS=halt_on_error=1"}
			native.Dir = canonicalTemp(t)
			commands := [2]*exec.Cmd{core, native}
			var logs [2]string
			for i, c := range commands {
				logs[i] = filepath.Join(c.Dir, "PUBLIC-fresh-scope.log")
				f, e := os.OpenFile(logs[i], os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
				if e != nil {
					t.Fatal(e)
				}
				t.Cleanup(func() { _ = f.Close() })
				c.Stdout = f
				c.Stderr = f
				for range i + 1 {
					extra, e := os.Open(os.DevNull)
					if e != nil {
						t.Fatal(e)
					}
					t.Cleanup(func() { _ = extra.Close() })
					c.ExtraFiles = append(c.ExtraFiles, extra)
				}
			}
			engine, e := accountengine.Prepare(context.Background(), core, corePin)
			if e != nil {
				t.Fatal(e)
			}
			if _, e = engine.AttachNativeHost(context.Background(), native, pin); e != nil {
				t.Fatal(e)
			}
			owner, e := NewLaunchOwnerWithSourceBroker(context.Background(), ChildSpec{core, corePin}, ChildSpec{native, pin}, engine)
			if e != nil {
				t.Fatal(e)
			}
			t.Cleanup(func() {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				_ = owner.Stop(ctx)
			})
			ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
			defer cancel()
			startErr := owner.Start(ctx)
			dump := func() string {
				a, _ := os.ReadFile(logs[0])
				b, _ := os.ReadFile(logs[1])
				state, _ := json.Marshal(owner.Status())
				return "owner=" + string(state) + " core=" + string(a) + " native=" + string(b)
			}
			waitFile := func(p string) {
				for {
					if _, e := os.Stat(p); e == nil {
						return
					}
					state := owner.Status()
					if state.CoreWaitComplete || state.NativeWaitComplete {
						t.Fatal("original held child exited before actual Core host readiness", startErr, state, dump())
					}
					select {
					case <-ctx.Done():
						t.Fatal("actual Core host readiness missing", startErr, dump())
					case <-time.After(2 * time.Millisecond):
					}
				}
			}
			waitFile(filepath.Join(core.Dir, "PUBLIC_CORE_HOST_READY"))
			if e = os.WriteFile(filepath.Join(native.Dir, "release-fresh-source"), []byte("PUBLIC actual Core host exists; not proof Ready/Root"), 0600); e != nil {
				t.Fatal(e)
			}
			recovery := strings.HasPrefix(mode, "fresh-ack-")
			marker := "PUBLIC_FRESH_TWO_SOURCES_NEW_PAIRS_CLOSED_SAME_CAPTURE_NOT_ROOT"
			if recovery {
				marker = "PUBLIC_FRESH_UNKNOWN_ORIGINAL_SCOPE_HELD_NO_REPLAY"
			}
			if mode == "stop-active" {
				marker = "PUBLIC_FRESH_SCOPE_READER_ACTIVE_CORE_MUST_REMAIN_ALIVE"
			}
			for {
				raw, _ := os.ReadFile(logs[1])
				if strings.Contains(string(raw), marker) {
					break
				}
				if strings.Contains(string(raw), "ERROR: AddressSanitizer") || strings.Contains(string(raw), "runtime error:") {
					t.Fatal("actual sanitizer failure", dump())
				}
				state := owner.Status()
				if state.CoreWaitComplete || state.NativeWaitComplete {
					t.Fatal("original held child exited during fresh Source/SDK flow", startErr, state, dump())
				}
				select {
				case <-ctx.Done():
					t.Fatal("actual fresh Source/SDK marker missing", startErr, dump())
				case <-time.After(2 * time.Millisecond):
				}
			}
			if recovery {
				for _, dir := range []string{core.Dir, native.Dir} {
					if e = os.WriteFile(filepath.Join(dir, "release-fresh-query"), []byte("PUBLIC original scope read-only query; not permission to retry"), 0600); e != nil {
						t.Fatal(e)
					}
				}
				for {
					raw, _ := os.ReadFile(logs[1])
					if strings.Contains(string(raw), "PUBLIC_FRESH_RECOVERED_READ_ONLY_NO_NEW_SCOPE_OR_AUTH") {
						break
					}
					select {
					case <-ctx.Done():
						t.Fatal("original UNKNOWN read-only recovery missing", dump())
					case <-time.After(2 * time.Millisecond):
					}
				}
			}
			drain, e := owner.DrainFreshScopesBeforeNodeClose(ctx)
			if e != nil || !drain.GracefulNativeDrained || drain.Unknown {
				t.Fatal("original Native STOP did not prove actual local graceful drain", e, drain, dump())
			}
			finalMarker := "PUBLIC_FRESH_BROKER_" + mode + "_STOP_ACK_ONLY_AFTER_TYPED_SOURCE_DRAIN_NOT_ROOT"
			for {
				raw, _ := os.ReadFile(logs[1])
				if strings.Contains(string(raw), finalMarker) {
					t.Log(string(raw))
					break
				}
				select {
				case <-ctx.Done():
					t.Fatal("final actual typed Source drain marker missing", dump())
				case <-time.After(2 * time.Millisecond):
				}
			}
			var report struct {
				Highest, Active uint64
				QueryCount      uint32 `json:"queryCount"`
				SameNodeApp     bool
				Records         []struct {
					Scope      uint64
					SourceID   string `json:"sourceId"`
					InstanceID string `json:"instanceId"`
				}
			}
			expected := uint64(2)
			if mode != "fresh-sequential" {
				expected = 1
			}
			for {
				raw, _ := os.ReadFile(filepath.Join(core.Dir, "PUBLIC_CORE_SCOPES.json"))
				if json.Unmarshal(raw, &report) == nil && report.Active == 0 && report.Highest == expected && len(report.Records) == int(expected) {
					break
				}
				select {
				case <-ctx.Done():
					t.Fatal("actual Core local scopes not drained", dump())
				case <-time.After(2 * time.Millisecond):
				}
			}
			if report.Highest != expected || !report.SameNodeApp || len(report.Records) != int(expected) {
				t.Fatal("actual same Node/App scope identity/once count differs", report, dump())
			}
			if expected == 2 && report.Records[0].SourceID == report.Records[1].SourceID {
				t.Fatal("second Source reused first immutable selection", report)
			}
			if recovery {
				if report.Highest != 1 || report.QueryCount > 1 || (mode == "fresh-ack-partial" && report.QueryCount != 0) || (mode == "fresh-ack-loss" && report.QueryCount != 1) {
					t.Fatal("recovery replayed scope/query or replaced partial frame", report, dump())
				}
			}
			_ = owner.Stop(ctx)
			if e = owner.Join(ctx); e != nil {
				t.Fatal(e, dump())
			}
			if !owner.LocalPhysicalReleased() || owner.Status().ProductionAdmission {
				t.Fatal("local original child/FD debt leaked or Root fabricated", owner.Status())
			}
		})
		if !passed {
			return
		} // preserve first failed case; do not wait/replay the same initialization failure
	}
}
