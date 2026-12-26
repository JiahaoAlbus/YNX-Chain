package main

import (
	"context"
	"errors"
	"flag"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestIDEProtectedTransportStartup(t *testing.T) {
	if os.Getenv("CLOUD_TEST_PROTECTED_CHILD") == "1" && len(flag.Args()) > 0 {
		os.Args = append([]string{os.Args[0]}, flag.Args()...)
		flag.CommandLine = flag.NewFlagSet(os.Args[0], flag.ExitOnError)
		main()
		return
	}
	if !errors.Is(errIDEListenerStartup, errIDEStartup) {
		t.Fatal("listener failure lost startup classification")
	}
	for _, configured := range []bool{false, true} {
		root := t.TempDir()
		state := filepath.Join(root, "state")
		args := []string{"-test.run=^TestIDEProtectedTransportStartup$", "--", "-require-ide-deployment", "-addr", "127.0.0.1:0", "-data", state}
		want := "protected Cloud deployment requires the original Auth, runtime and V2 DATA configuration"
		if configured {
			for _, key := range []string{"ide-deployment-config", "ide-auth-source-config", "ide-v2-data-node", "ide-v2-data-bridge"} {
				args = append(args, "-"+key, filepath.Join(root, "private-"+key))
			}
			want = "requires the complete V2 Auth, V4 receiver, V5 binary HTTP and reviewed LINK TLS build"
			if ideProtectedTransportsCompiled {
				want = "original IDE Auth Source or runtime configuration unavailable"
			}
		}
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		cmd := exec.CommandContext(ctx, os.Args[0], args...)
		cmd.Env = []string{"CLOUD_TEST_PROTECTED_CHILD=1", "HOME=" + root, "TMPDIR=" + root, "PATH=/usr/bin:/bin"}
		msg, err := cmd.CombinedOutput()
		cancel()
		var exit *exec.ExitError
		if !errors.As(err, &exit) || exit.ExitCode() != 1 || !strings.Contains(string(msg), want) || strings.Contains(string(msg), root) {
			t.Fatalf("incorrect or unredacted startup failure, configured=%v", configured)
		}
		if _, err := os.Lstat(state); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("failed startup opened state")
		}
	}
}
