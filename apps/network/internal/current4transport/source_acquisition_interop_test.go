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

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/accountengine"
)

// Actual Native strong acquisition and OriginalLaunch with PUBLIC Auth boundary
// controls only. Source pointer is made privately inside the Native fixture,
// never sent/minted by Go, and is not a production Root or selected user source.
func TestSourceBoundAccountAcquisitionInterop(t *testing.T) {
	fixture, pin := os.Getenv("YNX_SOURCE_ACCOUNT_FIXTURE"), os.Getenv("YNX_SOURCE_ACCOUNT_PIN")
	if fixture == "" || pin == "" {
		t.Skip("actual Source-bound CPP supplied by narrow original cmd wrapper")
	}
	_, parentPin := testImage(t)
	f, err := os.Open(fixture)
	if err != nil {
		t.Fatal(err)
	}
	h := sha256.New()
	_, err = io.Copy(h, f)
	_ = f.Close()
	if err != nil || hex.EncodeToString(h.Sum(nil)) != pin {
		t.Fatal("original Source fixture pin changed", err)
	}
	for _, mode := range []string{"source-normal", "source-revoked", "source-getter-zero", "source-retain-zero", "source-changed", "source-release-unknown"} {
		t.Run(mode, func(t *testing.T) {
			var cmds [2]*exec.Cmd
			var logs [2]string
			for i, role := range []string{"core", "native"} {
				c := exec.Command(fixture, role, parentPin, pin, pin, mode)
				c.Dir = canonicalTemp(t)
				c.Env = []string{"ASAN_OPTIONS=halt_on_error=1", "UBSAN_OPTIONS=halt_on_error=1"}
				logs[i] = filepath.Join(c.Dir, "public-source.log")
				out, err := os.OpenFile(logs[i], os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { _ = out.Close() })
				c.Stdout = out
				c.Stderr = out
				for range i + 1 {
					x, err := os.Open(os.DevNull)
					if err != nil {
						t.Fatal(err)
					}
					t.Cleanup(func() { _ = x.Close() })
					c.ExtraFiles = append(c.ExtraFiles, x)
				}
				cmds[i] = c
			}
			account := prepareAccount(t, cmds[0], cmds[1], pin)
			owner, err := NewLaunchOwnerWithSourceParentTransport(context.Background(), ChildSpec{cmds[0], pin}, ChildSpec{cmds[1], pin}, account)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				_ = owner.Stop(ctx)
			})
			ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
			defer cancel()
			startErr := owner.Start(ctx)
			wanted := "PUBLIC_SOURCE_ACCOUNT_" + mode + "_BOUNDARY_COMPLETE_NOT_ROOT"
			for {
				raw, _ := os.ReadFile(logs[1])
				coreRaw, _ := os.ReadFile(logs[0])
				if strings.Contains(string(raw), "runtime error:") || strings.Contains(string(raw), "ERROR: AddressSanitizer") || strings.Contains(string(coreRaw), "runtime error:") || strings.Contains(string(coreRaw), "ERROR: AddressSanitizer") {
					t.Fatalf("actual sanitizer failure native=%s core=%s", raw, coreRaw)
				}
				if strings.Contains(string(raw), wanted) {
					t.Log(string(raw))
					if mode == "source-release-unknown" && !strings.Contains(string(raw), "BORROW_HELD_PENDING") {
						t.Fatal("unknown Source release incorrectly reported closed", string(raw))
					}
					break
				}
				select {
				case <-ctx.Done():
					t.Fatalf("actual Source marker missing start=%v native=%s core=%s", startErr, raw, coreRaw)
				case <-time.After(2 * time.Millisecond):
				}
			}
			_ = owner.Stop(ctx)
			if err = owner.Join(ctx); err != nil {
				t.Fatal(err)
			}
			assertLaunchReleased(t, owner, cmds[0], cmds[1])
			if owner.Status().ProductionAdmission {
				t.Fatal("PUBLIC Source controls became Root")
			}
		})
	}
	_ = accountengine.Purpose
}
