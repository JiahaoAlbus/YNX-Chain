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

// This cross-language PUBLIC test invokes the actual private C++ launch mother.
// Independent image expectations come from the separately compiled fixture and
// this already-built test image, never from capsule DATA. It is not a Core App,
// Native six-function Source, Root admission or actual resource activation.
func TestCurrent4LaunchMotherInterop(t *testing.T) {
	fixture := os.Getenv("YNX_CURRENT4_MOTHER_FIXTURE")
	pin := os.Getenv("YNX_CURRENT4_MOTHER_SHA256")
	if fixture == "" || pin == "" {
		t.Skip("original C++ mother fixture supplied by narrow cmd CI wrapper")
	}
	image, parentPin := testImage(t)
	file, err := os.Open(fixture)
	if err != nil {
		t.Fatal(err)
	}
	h := sha256.New()
	_, err = io.Copy(h, file)
	_ = file.Close()
	if err != nil || hex.EncodeToString(h.Sum(nil)) != pin {
		t.Fatal("independently compiled C++ test image pin changed", err)
	}
	for _, mode := range []string{"success", "partial"} {
		t.Run(mode, func(t *testing.T) {
			var commands [2]*exec.Cmd
			var logs [2]string
			for i, role := range []string{"core", "native"} {
				childMode := "success"
				if i == 1 {
					childMode = mode
				}
				c := exec.Command(fixture, role, parentPin, pin, pin, childMode)
				c.Dir = canonicalTemp(t)
				c.Env = []string{"ASAN_OPTIONS=halt_on_error=1"}
				logs[i] = filepath.Join(c.Dir, "public-mother.log")
				log, err := os.OpenFile(logs[i], os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
				if err != nil {
					t.Fatal(err)
				}
				t.Cleanup(func() { _ = log.Close() })
				c.Stdout = log
				c.Stderr = log
				for range i + 1 {
					f, err := os.Open(os.DevNull)
					if err != nil {
						t.Fatal(err)
					}
					t.Cleanup(func() { _ = f.Close() })
					c.ExtraFiles = append(c.ExtraFiles, f)
				}
				commands[i] = c
			}
			owner, err := NewLaunchOwner(context.Background(), ChildSpec{commands[0], pin}, ChildSpec{commands[1], pin})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				_ = owner.Close(ctx)
			})
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			startErr := owner.Start(ctx)
			if mode == "success" && startErr != nil {
				t.Fatal(startErr)
			}
			wanted := "PUBLIC_MOTHER_SOCKET_IO_COMPLETE_NOT_POLICY"
			if mode == "partial" {
				wanted = "PUBLIC_PARTIAL_ADOPTED_LOCAL_DRAINED_NOT_ROOT"
			}
			for {
				raw, readErr := os.ReadFile(logs[1])
				if readErr != nil {
					t.Fatal(readErr)
				}
				if strings.Contains(string(raw), wanted) {
					t.Logf("actual cpp mode=%s: %s", mode, raw)
					break
				}
				select {
				case <-ctx.Done():
					coreRaw, _ := os.ReadFile(logs[0])
					t.Fatalf("actual C++ mother output missing start=%v native=%s core=%s", startErr, raw, coreRaw)
				case <-time.After(2 * time.Millisecond):
				}
			}
			if mode == "success" {
				raw, err := os.ReadFile(logs[0])
				if err != nil || !strings.Contains(string(raw), "PUBLIC_MOTHER_CAPTURED role=1 actual_fd=4") || !strings.Contains(string(raw), wanted) {
					t.Fatal("actual Core mother mismatch", err, string(raw))
				}
				raw, _ = os.ReadFile(logs[1])
				if !strings.Contains(string(raw), "PUBLIC_MOTHER_CAPTURED role=2 actual_fd=5") {
					t.Fatal("actual Native mother assumed descriptor3", string(raw))
				}
			}
			_ = owner.Stop(ctx)
			if err := owner.Join(ctx); err != nil {
				t.Fatal(err)
			}
			assertLaunchReleased(t, owner, commands[0], commands[1])
			s := owner.Status()
			if s.ParentCreator.ImageSHA256 != parentPin || s.ParentCreator.ImagePath != image || !s.CoreWaitComplete || !s.NativeWaitComplete || s.ProductionAdmission {
				t.Fatal("actual caller/wait DATA lost or promoted", s)
			}
		})
	}
}
