//go:build darwin || linux

package current4transport

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/accountengine"
)

// PUBLIC receipt-boundary controls are separate from the original Auth
// Root-empty composition. Neither supplies a positive EngineSource or proof.
// The narrow original wrapper owns compilation and the independently pinned
// fixture images; this driver supplies no Source/owner/chain/deadline fields.
func TestNormalNativeAccountRuntimeInterop(t *testing.T) {
	_, parentPin := testImage(t)
	for _, mode := range []string{"actual-root-empty", "public-notready", "public-unknown"} {
		t.Run(mode, func(t *testing.T) {
			prefix := "YNX_NORMAL_ACCOUNT_RUNTIME_"
			if mode == "actual-root-empty" {
				prefix += "ACTUAL_"
			}
			fixture, pin := os.Getenv(prefix+"FIXTURE"), os.Getenv(prefix+"PIN")
			if fixture == "" || pin == "" {
				t.Skip("NOT_SUPPLIED independently pinned " + mode + " original account-runtime fixture; PUBLIC receipt controls cannot substitute actual Auth")
			}
			decoded, e := hex.DecodeString(pin)
			if e != nil || len(decoded) != sha256.Size || hex.EncodeToString(decoded) != pin {
				t.Fatal("normal account-runtime fixture requires an independent lowercase SHA256")
			}
			f, e := os.Open(fixture)
			if e != nil {
				t.Fatal(e)
			}
			h := sha256.New()
			_, hashErr := io.Copy(h, f)
			closeErr := f.Close()
			if hashErr != nil || closeErr != nil || hex.EncodeToString(h.Sum(nil)) != pin {
				t.Fatal("normal account-runtime independent fixture pin changed", hashErr, closeErr)
			}
			var commands [2]*exec.Cmd
			var logs [2]string
			for i, role := range []string{"core", "native"} {
				cmd := exec.Command(fixture, role, parentPin, pin, pin, mode)
				cmd.Dir = canonicalTemp(t)
				cmd.Env = []string{"ASAN_OPTIONS=halt_on_error=1", "UBSAN_OPTIONS=halt_on_error=1"}
				logs[i] = filepath.Join(cmd.Dir, "PUBLIC-normal-account-runtime.log")
				out, e := os.OpenFile(logs[i], os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
				if e != nil {
					t.Fatal(e)
				}
				t.Cleanup(func() { _ = out.Close() })
				cmd.Stdout, cmd.Stderr = out, out
				for range i + 1 {
					extra, e := os.Open(os.DevNull)
					if e != nil {
						t.Fatal(e)
					}
					t.Cleanup(func() { _ = extra.Close() })
					cmd.ExtraFiles = append(cmd.ExtraFiles, extra)
				}
				commands[i] = cmd
			}
			account, e := accountengine.Prepare(context.Background(), commands[0], pin)
			if account != nil {
				t.Cleanup(func() {
					cleanup, cancel := context.WithTimeout(context.Background(), 5*time.Second)
					defer cancel()
					_, _ = account.Close(cleanup)
				})
			}
			if e != nil || account == nil {
				t.Fatal("original account partial preparation", e)
			}
			if _, e = account.AttachNativeHost(context.Background(), commands[1], pin); e != nil {
				t.Fatal("original account Native attachment", e)
			}
			owner, e := NewLaunchOwnerWithSourceBroker(context.Background(), ChildSpec{commands[0], pin}, ChildSpec{commands[1], pin}, account)
			if owner != nil {
				t.Cleanup(func() {
					cleanup, cancel := context.WithTimeout(context.Background(), 5*time.Second)
					defer cancel()
					_ = owner.Stop(cleanup)
					_ = owner.Join(cleanup)
					_ = owner.Stop(cleanup)
				})
			}
			if e != nil || owner == nil {
				t.Fatal("normal account-runtime v4 preparation", e)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
			defer cancel()
			startErr := owner.Start(ctx)
			readLogs := func() (string, string) {
				t.Helper()
				core, coreErr := os.ReadFile(logs[0])
				native, nativeErr := os.ReadFile(logs[1])
				if coreErr != nil || nativeErr != nil {
					t.Fatal("normal account-runtime log read", coreErr, nativeErr)
				}
				for _, raw := range [][]byte{core, native} {
					if strings.Contains(string(raw), "runtime error:") || strings.Contains(string(raw), "ERROR: AddressSanitizer") {
						t.Fatalf("normal account-runtime sanitizer failure core=%s native=%s", core, native)
					}
				}
				return string(core), string(native)
			}
			waitMarker := func(wanted string) {
				t.Helper()
				for {
					core, native := readLogs()
					if strings.Contains(native, wanted) {
						t.Log(native)
						return
					}
					state := owner.Status()
					if state.CoreWaitComplete || state.NativeWaitComplete {
						t.Fatalf("normal account-runtime child exited before result start=%v state=%+v core=%s native=%s", startErr, state, core, native)
					}
					select {
					case <-ctx.Done():
						t.Fatalf("normal account-runtime marker missing %s start=%v state=%+v core=%s native=%s", wanted, startErr, state, core, native)
					case <-time.After(2 * time.Millisecond):
					}
				}
			}
			marker := "PUBLIC_NORMAL_ACCOUNT_RUNTIME_" + mode
			waitMarker(marker + "_READY_FOR_STOP_NOT_ROOT")
			state := owner.Status()
			if !owner.HasSourceBroker() || state.SourceBroker == nil || state.SourceParent == nil || state.BrokerDrain == nil || state.ProductionAdmission || state.CoreInheritedFD <= 3 || state.NativeInheritedFD <= 3 || account.CoreInheritance().FD() <= 3 {
				t.Fatal("normal account-runtime lost distinct v4 custody or fabricated admission", state)
			}
			if live, e := owner.ProducerRunning(ctx); !live || e != nil {
				t.Fatal("ordinary Core stopped before its explicit owner cleanup", live, e, state)
			}
			var drain BrokerDrain
			var drainErr error
			if mode == "public-unknown" {
				bounded, cancelDrain := context.WithTimeout(ctx, 250*time.Millisecond)
				drain, drainErr = owner.DrainFreshScopesBeforeNodeClose(bounded)
				cancelDrain()
				if !errors.Is(drainErr, ErrBrokerUnknown) || drain.GracefulNativeDrained || !drain.Unknown || !drain.StopRequested || drain.FirstCause == "" {
					t.Fatal("pending opaque receipt was promoted into graceful STOP acknowledgement", drainErr, drain, owner.Status())
				}
				waitMarker(marker + "_UNKNOWN_RETAINED_NO_ACK_NOT_ROOT")
				if live, e := owner.ProducerRunning(ctx); !live || e != nil {
					t.Fatal("pending receipt killed Core before local owner stop", live, e)
				}
			} else {
				drain, drainErr = owner.DrainFreshScopesBeforeNodeClose(ctx)
				if drainErr != nil || !drain.GracefulNativeDrained || drain.Unknown || !drain.StopRequested {
					t.Fatal("normal account-runtime did not actually acknowledge local typed drain", drainErr, drain, owner.Status())
				}
				waitMarker(marker + "_STOP_ACK_DRAINED_NOT_ROOT")
			}
			control := owner.sourceBroker.control
			control.mu.Lock()
			nonce := control.nonce
			control.mu.Unlock()
			if nonce == 0 {
				t.Fatal("STOP did not retain its original selected nonce")
			}
			// On UNKNOWN a short first Stop initiates only local held-process
			// reclamation. A new cleanup wait budget is not a Source window or a
			// new STOP; the sole original waiters and original nonce remain held.
			stopCtx, cancelStop := context.WithTimeout(context.Background(), 250*time.Millisecond)
			stopErr := owner.Stop(stopCtx)
			cancelStop()
			cleanup, cancelCleanup := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancelCleanup()
			if e = owner.Join(cleanup); e != nil {
				t.Fatal("normal account-runtime original held children were not reaped", e, owner.Status())
			}
			finalStopErr := owner.Stop(cleanup)
			assertLaunchReleased(t, owner, commands[0], commands[1])
			state = owner.Status()
			control.mu.Lock()
			finalNonce := control.nonce
			control.mu.Unlock()
			if finalNonce != nonce || !owner.LocalPhysicalReleased() || state.BrokerDrain == nil || !state.BrokerDrain.LocalProcessReclaimed || state.ProductionAdmission || state.AccountLocalDrain.RemoteCompletionKnown || state.AccountLocalDrain.RemotePhysicalComplete {
				t.Fatal("runtime cleanup changed STOP, leaked local custody or fabricated remote completion", nonce, finalNonce, state)
			}
			if mode == "public-unknown" {
				_, native := readLogs()
				if stopErr == nil || finalStopErr == nil || state.BrokerDrain.GracefulNativeDrained || !state.BrokerDrain.Unknown || state.BrokerDrain.FirstCause != drain.FirstCause || strings.Contains(native, marker+"_STOP_ACK_DRAINED_NOT_ROOT") {
					t.Fatal("local reap washed original receipt UNKNOWN into SDK/Source acknowledgement", stopErr, finalStopErr, drain, state)
				}
			} else if !state.BrokerDrain.GracefulNativeDrained || state.BrokerDrain.Unknown {
				t.Fatal("observed real STOP acknowledgement was lost during local cleanup", state)
			}
		})
	}
}
