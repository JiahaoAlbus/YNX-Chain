//go:build darwin || linux

package dex

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestIndexOwnerLockSubprocess(t *testing.T) {
	mode := os.Getenv("YNX_DEX_LOCK_TEST_MODE")
	if mode == "" {
		return
	}
	lock, err := AcquireIndexOwnerLock(os.Getenv("YNX_DEX_LOCK_TEST_TARGET"))
	switch mode {
	case "must-refuse":
		if err == nil {
			_ = lock.Close()
			os.Exit(2)
		}
		os.Exit(0)
	case "exit-held":
		if err != nil {
			os.Exit(3)
		}
		// Deliberately exit without Close to check OS process-exit release.
		os.Exit(0)
	default:
		os.Exit(4)
	}
}

func TestIndexOwnerLockSerializesProcessesAndPreservesOriginals(t *testing.T) {
	dir := t.TempDir()
	target := filepath.Join(dir, "state.json")
	original := []byte("original state; not an index fixture")
	if err := os.WriteFile(target, original, 0o600); err != nil {
		t.Fatal(err)
	}
	lock, err := AcquireIndexOwnerLock(target)
	if err != nil {
		t.Fatal(err)
	}
	canonicalDir, err := filepath.EvalSymlinks(dir)
	if err != nil {
		t.Fatal(err)
	}
	if lock.Target() != filepath.Join(canonicalDir, "state.json") {
		t.Fatalf("unexpected canonical target %q", lock.Target())
	}
	if _, err := AcquireIndexOwnerLock(target); err == nil {
		t.Fatal("second local owner accepted")
	}
	alias := filepath.Join(t.TempDir(), "alias")
	if err := os.Symlink(dir, alias); err != nil {
		t.Fatal(err)
	}
	if _, err := AcquireIndexOwnerLock(filepath.Join(alias, "state.json")); err == nil {
		t.Fatal("directory alias bypassed lock")
	}
	child := func(mode string) {
		t.Helper()
		cmd := exec.Command(os.Args[0], "-test.run=^TestIndexOwnerLockSubprocess$")
		cmd.Env = append(os.Environ(), "YNX_DEX_LOCK_TEST_MODE="+mode, "YNX_DEX_LOCK_TEST_TARGET="+target)
		if output, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("child %s: %v %s", mode, err, output)
		}
	}
	child("must-refuse")
	if err := lock.Close(); err != nil {
		t.Fatal(err)
	}
	if err := lock.Close(); err != nil {
		t.Fatal(err)
	}
	child("exit-held")
	again, err := AcquireIndexOwnerLock(target)
	if err != nil {
		t.Fatalf("process exit did not release lock: %v", err)
	}
	if err := again.Close(); err != nil {
		t.Fatal(err)
	}
	after, err := os.ReadFile(target)
	if err != nil || string(after) != string(original) {
		t.Fatalf("original state changed: %v", err)
	}
	if _, err := os.Stat(target + ".writer.lock"); err != nil {
		t.Fatalf("lock original was removed: %v", err)
	}
}

func TestIndexOwnerLockRejectsUnsafeTargets(t *testing.T) {
	dir := t.TempDir()
	original := filepath.Join(dir, "original")
	if err := os.WriteFile(original, []byte("keep"), 0o600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "symlink")
	if err := os.Symlink(original, link); err != nil {
		t.Fatal(err)
	}
	if _, err := AcquireIndexOwnerLock(link); err == nil {
		t.Fatal("symlink target accepted")
	}
	hard := filepath.Join(dir, "hardlink")
	if err := os.Link(original, hard); err != nil {
		t.Fatal(err)
	}
	if _, err := AcquireIndexOwnerLock(hard); err == nil {
		t.Fatal("hard-linked target accepted")
	}
	if _, err := AcquireIndexOwnerLock(filepath.Join(dir, "state.writer.lock")); err == nil {
		t.Fatal("lock file accepted as data")
	}
	wide := filepath.Join(dir, "wide")
	if err := os.Mkdir(wide, 0o777); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(wide, 0o777); err != nil {
		t.Fatal(err)
	}
	if _, err := AcquireIndexOwnerLock(filepath.Join(wide, "state")); err == nil || !strings.Contains(err.Error(), "owner-controlled") {
		t.Fatalf("writable parent accepted: %v", err)
	}
	after, err := os.ReadFile(original)
	if err != nil || string(after) != "keep" {
		t.Fatal("unsafe target was modified")
	}
}
