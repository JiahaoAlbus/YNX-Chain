package current4transport

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// The original narrow cmd wrapper compiles the actual C++ normal backend and
// its PUBLIC profile-boundary opponent. Neither a test argument nor the launch
// capsule supplies a genuine Source, registration, account selection or grant.
func TestNormalNativeProfileLifecycleInterop(t *testing.T) {
	fixture, pin := os.Getenv("YNX_NORMAL_PROFILE_FIXTURE"), os.Getenv("YNX_NORMAL_PROFILE_PIN")
	if fixture == "" || pin == "" {
		t.Skip("actual normal Native profile fixture supplied by narrow original wrapper")
	}
	decoded, err := hex.DecodeString(pin)
	if err != nil || len(decoded) != sha256.Size || hex.EncodeToString(decoded) != pin {
		t.Fatal("normal Native profile fixture requires an independent lowercase SHA256")
	}
	f, err := os.Open(fixture)
	if err != nil {
		t.Fatal(err)
	}
	h := sha256.New()
	_, hashErr := io.Copy(h, f)
	closeErr := f.Close()
	if hashErr != nil || closeErr != nil || hex.EncodeToString(h.Sum(nil)) != pin {
		t.Fatal("normal Native profile fixture independent pin changed", hashErr, closeErr)
	}
	_, parentPin := testImage(t)
	for _, mode := range []string{"profile-close-reentry", "profile-pre-acquire-failure", "profile-post-acquire-failure"} {
		t.Run(mode, func(t *testing.T) {
			var cmds [2]*exec.Cmd
			var logs [2]string
			for i, role := range []string{"core", "native"} {
				cmd := exec.Command(fixture, role, parentPin, pin, pin, mode)
				cmd.Dir = canonicalTemp(t)
				cmd.Env = []string{"ASAN_OPTIONS=halt_on_error=1", "UBSAN_OPTIONS=halt_on_error=1"}
				logs[i] = filepath.Join(cmd.Dir, "PUBLIC-normal-profile.log")
				out, e := os.OpenFile(logs[i], os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
				if e != nil {
					t.Fatal(e)
				}
				t.Cleanup(func() { _ = out.Close() })
				cmd.Stdout, cmd.Stderr = out, out
				// Real existing inherited files force all protected purposes away
				// from FD3. Only Attach/Seal chooses the resulting descriptors.
				for range i + 1 {
					extra, e := os.Open(os.DevNull)
					if e != nil {
						t.Fatal(e)
					}
					t.Cleanup(func() { _ = extra.Close() })
					cmd.ExtraFiles = append(cmd.ExtraFiles, extra)
				}
				cmds[i] = cmd
			}
			account := prepareAccount(t, cmds[0], cmds[1], pin)
			owner, prepareErr := NewLaunchOwnerWithSourceParentTransport(context.Background(), ChildSpec{cmds[0], pin}, ChildSpec{cmds[1], pin}, account)
			// A partial returned with an error still belongs to this one cleanup
			// owner. No test cleanup calls either Cmd.Wait independently.
			if owner != nil {
				t.Cleanup(func() {
					cleanup, cancel := context.WithTimeout(context.Background(), 5*time.Second)
					defer cancel()
					_ = owner.Stop(cleanup)
				})
			}
			if prepareErr != nil || owner == nil {
				t.Fatal("normal profile launch preparation", prepareErr)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
			defer cancel()
			startErr := owner.Start(ctx)
			wanted := "PUBLIC_NORMAL_PROFILE_" + mode + "_LIFETIME_DRAINED_NOT_ROOT"
			for {
				native, nativeErr := os.ReadFile(logs[1])
				core, coreErr := os.ReadFile(logs[0])
				if nativeErr != nil || coreErr != nil {
					t.Fatal("normal profile fixture log read", nativeErr, coreErr)
				}
				for _, raw := range [][]byte{native, core} {
					if strings.Contains(string(raw), "runtime error:") || strings.Contains(string(raw), "ERROR: AddressSanitizer") {
						t.Fatalf("actual normal profile sanitizer failure native=%s core=%s", native, core)
					}
				}
				if strings.Contains(string(native), wanted) {
					t.Log(string(native))
					break
				}
				state := owner.Status()
				if state.CoreWaitComplete || state.NativeWaitComplete {
					t.Fatalf("normal profile child exited before its lifecycle result start=%v state=%+v native=%s core=%s", startErr, state, native, core)
				}
				select {
				case <-ctx.Done():
					t.Fatalf("normal profile lifecycle marker missing start=%v state=%+v native=%s core=%s", startErr, owner.Status(), native, core)
				case <-time.After(2 * time.Millisecond):
				}
			}
			state := owner.Status()
			if state.CoreInheritedFD <= 3 || state.NativeInheritedFD <= 3 || account.CoreInheritance().FD() <= 3 || state.SourceParent == nil || state.SourceBroker != nil || state.ProductionAdmission {
				t.Fatal("profile test lost distinct v3 custody or fabricated admission", state)
			}
			// Native profile failure/close is optional. The original producer
			// remains held and live until this test's explicit whole-owner Stop.
			if live, e := owner.ProducerRunning(ctx); !live || e != nil {
				t.Fatal("Native profile lifetime stopped the ordinary producer", live, e, state)
			}
			_ = owner.Stop(ctx)
			if err = owner.Join(ctx); err != nil {
				t.Fatal(err)
			}
			assertLaunchReleased(t, owner, cmds[0], cmds[1])
			state = owner.Status()
			if !owner.LocalPhysicalReleased() || state.ProductionAdmission || state.AccountLocalDrain.RemoteCompletionKnown || state.AccountLocalDrain.RemotePhysicalComplete {
				t.Fatal("profile lifetime leaked local custody or promoted local cleanup into remote authority", state)
			}
		})
	}
}
