//go:build darwin || linux

package current4transport

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/internal/accountengine"
)

func TestFreshStopIdleEventWait(t *testing.T) {
	fixture, pin := os.Getenv("YNX_PUBLIC_STOP_IDLE_FIXTURE"), os.Getenv("YNX_PUBLIC_STOP_IDLE_PIN")
	if fixture == "" || pin == "" {
		t.Skip("NOT_SUPPLIED PUBLIC original-process idle STOP fixture")
	}
	raw, err := os.ReadFile(fixture)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(raw)
	if hex.EncodeToString(sum[:]) != pin {
		t.Fatal("independent fixture pin mismatch")
	}
	_, parentPin := testImage(t)
	for _, mode := range []string{"idle-stop", "replaced-slot"} {
		t.Run(mode, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
			defer cancel()
			var commands [2]*exec.Cmd
			var logs [2]string
			for i, role := range []string{"core", "native"} {
				cmd := exec.Command(fixture, role, parentPin, pin, pin, mode)
				cmd.Dir = canonicalTemp(t)
				cmd.Env = []string{"ASAN_OPTIONS=halt_on_error=1", "UBSAN_OPTIONS=halt_on_error=1"}
				logs[i] = filepath.Join(cmd.Dir, "PUBLIC-stop-idle.log")
				out, e := os.OpenFile(logs[i], os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
				if e != nil {
					t.Fatal(e)
				}
				t.Cleanup(func() { _ = out.Close() })
				cmd.Stdout, cmd.Stderr = out, out
				for range i + 1 {
					f, e := os.Open(os.DevNull)
					if e != nil {
						t.Fatal(e)
					}
					t.Cleanup(func() { _ = f.Close() })
					cmd.ExtraFiles = append(cmd.ExtraFiles, f)
				}
				commands[i] = cmd
			}
			account, e := accountengine.Prepare(ctx, commands[0], pin)
			if e != nil {
				t.Fatal(e)
			}
			if _, e = account.AttachNativeHost(ctx, commands[1], pin); e != nil {
				t.Fatal(e)
			}
			owner, e := NewLaunchOwnerWithSourceBroker(ctx, ChildSpec{commands[0], pin}, ChildSpec{commands[1], pin}, account)
			if e != nil {
				t.Fatal(e)
			}
			t.Cleanup(func() {
				cleanup, done := context.WithTimeout(context.Background(), 5*time.Second)
				defer done()
				_ = owner.Stop(cleanup)
				_ = owner.Join(cleanup)
			})
			if e = os.WriteFile(filepath.Join(commands[1].Dir, "PUBLIC-own-stop-slot"), []byte(strconv.Itoa(owner.sourceBroker.control.inherited)), 0600); e != nil {
				t.Fatal(e)
			}
			startErr := owner.Start(ctx)
			text := func() string {
				b, e := os.ReadFile(logs[1])
				if e != nil {
					t.Fatal(e)
				}
				return string(b)
			}
			marker := "PUBLIC_STOP_IDLE_READY_FOR_ORIGINAL_STOP_NOT_ROOT"
			if mode == "replaced-slot" {
				marker = "PUBLIC_STOP_IDLE_REPLACED_SLOT_REJECTED_REPLACEMENT_RETAINED_NOT_ROOT"
			}
			for !strings.Contains(text(), marker) {
				s := owner.Status()
				if s.NativeWaitComplete {
					t.Fatalf("Native exited before idle boundary start=%v status=%+v log=%s", startErr, s, text())
				}
				select {
				case <-ctx.Done():
					t.Fatal(ctx.Err(), text())
				case <-time.After(2 * time.Millisecond):
				}
			}
			if !strings.Contains(text(), "PUBLIC_STOP_IDLE_READS=0") {
				t.Fatal("idle path performed executable reads", text())
			}
			bounded, end := context.WithTimeout(ctx, 200*time.Millisecond)
			drain, drainErr := owner.DrainFreshScopesBeforeNodeClose(bounded)
			end()
			if drainErr == nil || drain.GracefulNativeDrained || !drain.Unknown {
				t.Fatal("raw fixture without SDK closure acquired graceful ACK", drain, drainErr, text())
			}
			if mode == "idle-stop" && !strings.Contains(text(), "PUBLIC_STOP_IDLE_ORIGINAL_NONCE=") {
				t.Fatal("queued original STOP never observed", text())
			}
			cleanup, done := context.WithTimeout(context.Background(), 5*time.Second)
			defer done()
			stopErr := owner.Stop(cleanup)
			_ = owner.Join(cleanup)
			if !owner.LocalPhysicalReleased() || !errors.Is(stopErr, ErrBrokerUnknown) {
				t.Fatal("same local owner not reclaimed with UNKNOWN", stopErr, owner.Status())
			}
			t.Log(text())
		})
	}
}
