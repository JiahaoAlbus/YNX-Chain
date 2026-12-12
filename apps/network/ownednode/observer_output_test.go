package ownednode

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	cometconsensus "github.com/cometbft/cometbft/consensus"
)

const observerPrivateTestConfig = "[rpc]\nladdr = \"\"\n[p2p]\nladdr = \"\"\npex = false\nmax_num_outbound_peers = 0\n"

func TestObserverOriginalManagedOutputPaths(t *testing.T) {
	if runtime.GOOS != "darwin" && runtime.GOOS != "linux" {
		t.Skip("requires native file ownership metadata")
	}
	// Same Core writer as the pinned observer revision. The supplied full
	// observer run already proves peer/start/stop; only exercise NewWAL here.
	if isolatedPath := os.Getenv("YNX_TEST_OBSERVER_PRIVATE_WAL"); isolatedPath != "" {
		tempRoot := os.Getenv("GOTMPDIR")
		if tempRoot == "" {
			tempRoot = os.TempDir()
		}
		temp, err := filepath.EvalSymlinks(tempRoot)
		if err != nil {
			t.Fatal(err)
		}
		relative, err := filepath.Rel(temp, isolatedPath)
		if err != nil || !strings.HasPrefix(relative, "TestObserverOriginalManagedOutputPaths") ||
			!(strings.HasSuffix(relative, "/private-test-escape.wal") ||
				strings.HasSuffix(relative, "/managed/data/data/cs.wal/wal")) {
			t.Fatal("Core WAL reexec requires the private test's new file")
		}
		parent, err := filepath.EvalSymlinks(filepath.Dir(isolatedPath))
		if err != nil || parent != filepath.Dir(isolatedPath) {
			t.Fatal("Core WAL reexec requires a physical private test parent", err)
		}
		info, err := os.Lstat(parent)
		if err != nil || !info.IsDir() || info.Mode().Perm() != 0700 {
			t.Fatal("Core WAL reexec requires a private test parent", err)
		}
		if _, err := os.Lstat(isolatedPath); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("private test WAL must be absent", err)
		}
		wal, err := cometconsensus.NewWAL(isolatedPath)
		if err != nil {
			t.Fatal(err)
		}
		if err := wal.Start(); err != nil {
			t.Fatal(err)
		}
		if err := wal.Stop(); err != nil {
			t.Fatal(err)
		}
		wal.Wait()
		return
	}
	base, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(base, 0700); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(base, "managed")
	home := filepath.Join(dir, "data")
	for _, name := range []string{dir, home, filepath.Join(home, "config")} {
		if err := os.Mkdir(name, 0700); err != nil {
			t.Fatal(err)
		}
	}
	m := &Manager{directory: dir, uid: uint32(os.Geteuid())}
	outside := filepath.Join(base, "private-test-escape.wal")
	config := func(extra string) string { return observerPrivateTestConfig + extra }
	validate := func(raw string) error {
		_, err := m.validateObserverTOML([]byte(raw))
		return err
	}
	t.Run("absolute-output-actual-Comet-writer", func(t *testing.T) {
		raw := config(fmt.Sprintf("[consensus]\nwal_file = %q\n", outside))
		if err := validate(raw); !errors.Is(err, ErrObserverInputs) {
			// Demonstrate the missing guard using only this fixture-owned file.
			if err == nil {
				conf, err := m.validateObserverTOML([]byte(raw))
				if err != nil {
					t.Fatal(err)
				}
				ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
				defer cancel()
				command := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestObserverOriginalManagedOutputPaths$")
				command.Env = append(os.Environ(), "YNX_TEST_OBSERVER_PRIVATE_WAL="+conf.Consensus.WalFile())
				if output, err := command.CombinedOutput(); err != nil {
					t.Fatalf("actual Core WAL path exercise: %v %s", err, output)
				}
				info, err := os.Stat(outside)
				if err != nil || info.Size() == 0 {
					t.Fatal("Core writer did not open the configured private test path", err)
				}
				t.Logf("original Core WAL writer created %d bytes outside the managed home; child PID %d Wait 0", info.Size(), command.Process.Pid)
			}
			t.Fatalf("absolute WAL output not refused: %v", err)
		}
		if _, err := os.Lstat(outside); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("rejected config produced output", err)
		}
	})
	for _, tt := range []struct{ name, raw string }{
		{"traversal", config("[consensus]\nwal_file = \"../../escape.wal\"\n")},
		{"aliases-rejected", config("[consensus]\nwal_file = \"data/cs.wal/../cs.wal/wal\"\n")},
		{"nondefault-private-output", config("[consensus]\nwal_file = \"config/genesis.json\"\n")},
		{"address-book-absolute", fmt.Sprintf("%saddr_book_file = %q\n", observerPrivateTestConfig, outside)},
		{"mempool-WAL", config("[mempool]\nwal_dir = \"data/mem\"\n")},
	} {
		t.Run(tt.name, func(t *testing.T) {
			if err := validate(tt.raw); !errors.Is(err, ErrObserverInputs) {
				t.Fatalf("unsafe observer config admitted: %v", err)
			}
		})
	}
	t.Run("explicit-default", func(t *testing.T) {
		raw := observerPrivateTestConfig + "addr_book_file = \"config/addrbook.json\"\n[consensus]\nwal_file = \"data/cs.wal/wal\"\n"
		if err := validate(raw); err != nil {
			t.Fatal("official explicit default path", err)
		}
	})
	t.Run("default-WAL-and-cold-recheck", func(t *testing.T) {
		if err := validate(observerPrivateTestConfig); err != nil {
			t.Fatal(err)
		}
		dbDir := filepath.Join(home, "data")
		walDir := filepath.Join(dbDir, "cs.wal")
		foreign := filepath.Join(base, "isolated-destination")
		if err := os.Mkdir(foreign, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(foreign, dbDir); err != nil {
			t.Fatal(err)
		}
		if err := validate(observerPrivateTestConfig); !errors.Is(err, ErrObserverInputs) {
			t.Fatal("DB parent symlink", err)
		}
		if err := os.Remove(dbDir); err != nil {
			t.Fatal(err)
		}
		if err := os.Mkdir(dbDir, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(foreign, walDir); err != nil {
			t.Fatal(err)
		}
		if err := validate(observerPrivateTestConfig); !errors.Is(err, ErrObserverInputs) {
			t.Fatal("WAL directory alias", err)
		}
		if err := os.Remove(walDir); err != nil {
			t.Fatal(err)
		}
		if err := os.Mkdir(walDir, 0700); err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(walDir, "wal")
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer cancel()
		command := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestObserverOriginalManagedOutputPaths$")
		command.Env = append(os.Environ(), "YNX_TEST_OBSERVER_PRIVATE_WAL="+path)
		if output, err := command.CombinedOutput(); err != nil {
			t.Fatalf("default Core WAL: %v %s", err, output)
		}
		if err := validate(observerPrivateTestConfig); err != nil {
			t.Fatal("Core default WAL rejected on cold read", err)
		}
		if err := os.Link(path, filepath.Join(walDir, "wal.000")); err != nil {
			t.Fatal(err)
		}
		if err := validate(observerPrivateTestConfig); !errors.Is(err, ErrObserverInputs) {
			t.Fatal("rotated WAL hardlink", err)
		}
		if err := os.Remove(filepath.Join(walDir, "wal.000")); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(path, filepath.Join(walDir, "wal.CORRUPTED")); err != nil {
			t.Fatal(err)
		}
		if err := validate(observerPrivateTestConfig); !errors.Is(err, ErrObserverInputs) {
			t.Fatal("Core repair path symlink", err)
		}
		if err := os.Remove(filepath.Join(walDir, "wal.CORRUPTED")); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(path, filepath.Join(home, "config", "addrbook.json")); err != nil {
			t.Fatal(err)
		}
		if err := validate(observerPrivateTestConfig); !errors.Is(err, ErrObserverInputs) {
			t.Fatal("address book symlink", err)
		}
		t.Logf("original Core default WAL writer PID %d Wait 0", command.Process.Pid)
	})
}
