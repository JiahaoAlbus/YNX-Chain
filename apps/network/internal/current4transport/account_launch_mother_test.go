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

// This uses the actual C++ launch mother and genuine physical account channel.
// The original SDK test opponent reports DATA/NotReady, never an account proof,
// canonical owner selection, Root, funds operation or production Source.
func TestCurrent4AccountLaunchMotherInterop(t *testing.T) {
	fixture, pin := os.Getenv("YNX_ACCOUNT_MOTHER_FIXTURE"), os.Getenv("YNX_ACCOUNT_MOTHER_SHA256")
	if fixture == "" || pin == "" {
		t.Skip("actual CPP mother fixture supplied by narrow original cmd wrapper")
	}
	_, parentPin := testImage(t)
	file, err := os.Open(fixture)
	if err != nil {
		t.Fatal(err)
	}
	hash := sha256.New()
	_, err = io.Copy(hash, file)
	_ = file.Close()
	if err != nil || hex.EncodeToString(hash.Sum(nil)) != pin {
		t.Fatal("compiled original CPP input changed", err)
	}
	for _, mode := range []string{"normal", "oversize", "replyoversize", "truncated", "cancel", "body", "initialdeadline", "timeout", "concurrentclose", "maxframe"} {
		t.Run(mode, func(t *testing.T) {
			var commands [2]*exec.Cmd
			var logs [2]string
			for i, role := range []string{"core", "native"} {
				c := exec.Command(fixture, role, parentPin, pin, pin, mode)
				c.Dir = canonicalTemp(t)
				c.Env = []string{"ASAN_OPTIONS=halt_on_error=1", "UBSAN_OPTIONS=halt_on_error=1"}
				logs[i] = filepath.Join(c.Dir, "public-account-mother.log")
				out, err := os.OpenFile(logs[i], os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { _ = out.Close() })
				c.Stdout = out
				c.Stderr = out
				for range i + 2 {
					extra, err := os.Open(os.DevNull)
					if err != nil {
						t.Fatal(err)
					}
					t.Cleanup(func() { _ = extra.Close() })
					c.ExtraFiles = append(c.ExtraFiles, extra)
				}
				commands[i] = c
			}
			account, err := accountengine.Prepare(context.Background(), commands[0], pin)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				_, _ = account.Close(ctx)
			})
			nativeAccount, attachErr := account.AttachNativeHost(context.Background(), commands[1], pin)
			if attachErr != nil {
				t.Fatal(attachErr)
			}
			owner, err := NewLaunchOwnerWithAccountEngine(context.Background(), ChildSpec{commands[0], pin}, ChildSpec{commands[1], pin}, account)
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
			wanted := "PUBLIC_GENUINE_ACCOUNT_CHANNEL_" + mode + "_LOCAL_DRAINED_REMOTE_UNKNOWN_NOT_ROOT"
			releasedCancel := false
			for {
				raw, readErr := os.ReadFile(logs[1])
				if readErr != nil {
					t.Fatal(readErr)
				}
				coreRaw, _ := os.ReadFile(logs[0])
				if strings.Contains(string(raw), "ERROR: AddressSanitizer") || strings.Contains(string(raw), "runtime error:") || strings.Contains(string(coreRaw), "ERROR: AddressSanitizer") || strings.Contains(string(coreRaw), "runtime error:") {
					t.Fatalf("actual sanitizer failure native=%s core=%s", raw, coreRaw)
				}
				if (mode == "cancel" || mode == "concurrentclose") && !releasedCancel && strings.Contains(string(coreRaw), "PUBLIC_ACCOUNT_REQUEST_HELD_NOT_ACK") {
					if err = os.WriteFile(filepath.Join(commands[1].Dir, "release-cancel"), []byte("PUBLIC actual request held, no ACK"), 0600); err != nil {
						t.Fatal(err)
					}
					releasedCancel = true
				}
				if strings.Contains(string(raw), wanted) {
					t.Logf("actual CPP mode=%s, C4fd=%d/%d accountfd=%d/%d: %s", mode, owner.Status().CoreInheritedFD, owner.Status().NativeInheritedFD, account.CoreInheritance().FD(), nativeAccount.FD(), raw)
					break
				}
				select {
				case <-ctx.Done():
					t.Fatalf("actual CPP marker missing start=%v native=%s core=%s", startErr, raw, coreRaw)
				case <-time.After(2 * time.Millisecond):
				}
			}
			if (mode == "cancel" || mode == "concurrentclose") && !releasedCancel {
				t.Fatal("cancel was not gated by actual original request barrier")
			}
			_ = owner.Stop(ctx)
			if err = owner.Join(ctx); err != nil {
				t.Fatal(err)
			}
			assertLaunchReleased(t, owner, commands[0], commands[1])
			state := owner.Status()
			if !state.AccountEngineConfigured || !state.AccountLocalDrain.LocalComplete || state.AccountLocalDrain.RemoteCompletionKnown || state.AccountLocalDrain.RemotePhysicalComplete || state.ProductionAdmission {
				t.Fatal("local channel drain promoted into remote account completion", state)
			}
		})
	}
}
