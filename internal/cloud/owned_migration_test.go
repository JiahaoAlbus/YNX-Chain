package cloud

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestP04ExplicitStateDoesNotMigrateOrInitialize(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "original.json")
	if err := writeLegacyState(path, 2, newState()); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if s, err := New(Config{StatePath: path, RequireExistingState: true}); err == nil {
		_ = s.Close()
		t.Fatal("explicit selection migrated an old schema")
	}
	if after, err := os.ReadFile(path); err != nil || !bytes.Equal(before, after) {
		t.Fatalf("legacy snapshot changed: %v", err)
	}
	for _, suffix := range []string{".object-commit", ".v2.bak"} {
		if _, err := os.Lstat(path + suffix); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("legacy selection created %s: %v", suffix, err)
		}
	}
	missing := filepath.Join(dir, "missing.json")
	if s, err := New(Config{StatePath: missing, RequireExistingState: true}); !errors.Is(err, os.ErrNotExist) {
		if s != nil {
			_ = s.Close()
		}
		t.Fatalf("missing original selection: %v", err)
	}
	if _, err := os.Lstat(missing); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("created missing state: %v", err)
	}
	if _, err := os.Lstat(missing + ".object-commit"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("created missing journal: %v", err)
	}
}

func TestP04OwnedMigrationKilledColdOriginal(t *testing.T) {
	if os.Getenv("P04_MIGRATION_CHILD") == "1" {
		dir := os.Getenv("P04_MIGRATION_DIR")
		owner, err := acquireCloudDataOwner(dir)
		if err != nil {
			os.Exit(31)
		}
		calls := 0
		_, _ = New(Config{StatePath: filepath.Join(dir, "state.json"), stateOwner: owner, stateDirectorySync: func(string) error {
			calls++
			if calls == 3 {
				fmt.Println("PUBLIC_MIGRATION_ENTERED")
				_, _ = io.Copy(io.Discard, os.Stdin)
			}
			return nil
		}})
		os.Exit(32)
	}
	dir := filepath.Join(t.TempDir(), "data")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "state.json")
	if err := writeLegacyState(path, 2, newState()); err != nil {
		t.Fatal(err)
	}
	original, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestP04OwnedMigrationKilledColdOriginal$")
	cmd.Env = []string{"P04_MIGRATION_CHILD=1", "P04_MIGRATION_DIR=" + dir}
	in, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if cmd.ProcessState == nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	})
	line, err := bufio.NewReader(out).ReadString('\n')
	if err != nil || line != "PUBLIC_MIGRATION_ENTERED\n" {
		t.Fatalf("child migration: %q %v", line, err)
	}
	if other, e := acquireCloudDataOwner(dir); !errors.Is(e, errCloudStateWriterBusy) {
		if other != nil {
			_ = other.Close()
		}
		t.Fatalf("migration owner: %v", e)
	}
	if err = cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = cmd.Wait()
	owner, err := acquireCloudDataOwner(dir)
	if err != nil {
		t.Fatal(err)
	}
	s, err := New(Config{StatePath: path, stateOwner: owner})
	if err != nil {
		_ = owner.Close()
		t.Fatal(err)
	}
	defer s.Close()
	if _, err = s.Usage(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("cold migration fence: %v", err)
	}
	obs, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || obs.Action != "schema.migrate" || obs.Outcome != "COMMITTED" {
		t.Fatalf("cold original: %+v %v", obs, err)
	}
	backup, err := os.ReadFile(path + ".v2.bak")
	if err != nil || !bytes.Equal(backup, original) {
		t.Fatalf("original backup: %v", err)
	}
}

func TestP04OwnedMigrationOriginalBackupAndColdUnknown(t *testing.T) {
	for _, uncertain := range []bool{false, true} {
		t.Run(map[bool]string{false: "normal", true: "unknown"}[uncertain], func(t *testing.T) {
			dir := filepath.Join(t.TempDir(), "data")
			if err := os.Mkdir(dir, 0700); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(dir, "state.json")
			if err := writeLegacyState(path, 2, newState()); err != nil {
				t.Fatal(err)
			}
			original, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			owner, err := acquireCloudDataOwner(dir)
			if err != nil {
				t.Fatal(err)
			}
			cfg := Config{StatePath: path, stateOwner: owner}
			failure := errors.New("PUBLIC migration sync failure")
			calls := 0
			if uncertain {
				cfg.stateDirectorySync = func(string) error {
					calls++
					if calls == 3 {
						return failure
					}
					return nil
				}
			}
			s, err := New(cfg)
			if uncertain {
				if !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, failure) {
					t.Fatalf("migration unknown: %v calls=%d", err, calls)
				}
				cfg.stateDirectorySync = nil
				s, err = New(cfg)
				if err != nil {
					t.Fatal(err)
				}
				if _, err = s.Usage(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
					t.Fatalf("cold fence: %v", err)
				}
				obs, err := s.ReconcileObjectCommit(context.Background())
				if err != nil || obs.Action != "schema.migrate" || obs.Outcome != "COMMITTED" {
					t.Fatalf("original migration: %+v %v", obs, err)
				}
			} else if err != nil {
				t.Fatal(err)
			}
			defer s.Close()
			if s.state.SchemaVersion != CurrentStateSchemaVersion {
				t.Fatalf("schema: %d", s.state.SchemaVersion)
			}
			backup, err := os.ReadFile(path + ".v2.bak")
			if err != nil || !bytes.Equal(backup, original) {
				t.Fatalf("original backup: %v", err)
			}
		})
	}
}

func TestP04OwnedMigrationPendingDoesNotRewriteOriginal(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "state.json")
	if err := writeLegacyState(path, 2, newState()); err != nil {
		t.Fatal(err)
	}
	original, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	f, err := openObjectIntent(path+".object-commit", true)
	if err != nil {
		t.Fatal(err)
	}
	err = writeObjectIntent(f, objectCommitIntent{Version: 1, State: "pending", Action: "PUBLIC.prior", Previous: strings.Repeat("a", 64), Integrity: strings.Repeat("b", 64)})
	closeErr := f.Close()
	if err != nil || closeErr != nil {
		t.Fatalf("intent: %v %v", err, closeErr)
	}
	owner, err := acquireCloudDataOwner(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer owner.Close()
	if _, err = New(Config{StatePath: path, stateOwner: owner}); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("pending migration: %v", err)
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(original, after) {
		t.Fatalf("original changed: %v", err)
	}
	if _, err = os.Lstat(path + ".v2.bak"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("unexpected backup: %v", err)
	}
}
