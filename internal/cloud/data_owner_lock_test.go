package cloud

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestP04DataOwnerProcessCrashReleasesOriginal(t *testing.T) {
	if os.Getenv("P04_DATA_OWNER_CHILD") == "1" {
		owner, err := acquireCloudDataOwner(os.Getenv("P04_DATA_OWNER_DIR"))
		if err != nil {
			os.Exit(31)
		}
		_ = owner
		fmt.Println("PUBLIC_OWNER_HELD")
		_, _ = io.Copy(io.Discard, os.Stdin)
		os.Exit(0)
	}
	dir := filepath.Join(t.TempDir(), "data")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestP04DataOwnerProcessCrashReleasesOriginal$")
	cmd.Env = []string{"P04_DATA_OWNER_CHILD=1", "P04_DATA_OWNER_DIR=" + dir}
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
	if err != nil || line != "PUBLIC_OWNER_HELD\n" {
		t.Fatalf("original owner not acquired: %q %v", line, err)
	}
	if other, err := acquireCloudDataOwner(dir); !errors.Is(err, errCloudStateWriterBusy) {
		if other != nil {
			_ = other.Close()
		}
		t.Fatalf("second owner admitted: %v", err)
	}
	if err = cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = cmd.Wait()
	owner, err := acquireCloudDataOwner(dir)
	if err != nil {
		t.Fatalf("crash did not release owner: %v", err)
	}
	if err = owner.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestP04DataOwnerStableAcrossDirectoryReplacement(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "data")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	owner, err := acquireCloudDataOwner(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer owner.Close()
	if err = owner.verify(); err != nil {
		t.Fatal(err)
	}
	if err = os.Rename(dir, filepath.Join(root, "previous")); err != nil {
		t.Fatal(err)
	}
	if err = os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err = owner.verify(); err == nil {
		t.Fatal("replaced data directory was accepted")
	}
	if other, err := acquireCloudDataOwner(dir); !errors.Is(err, errCloudStateWriterBusy) {
		if other != nil {
			_ = other.Close()
		}
		t.Fatalf("replacement escaped the original owner: %v", err)
	}
}

func TestP04DataOwnerSidecarReplacementCannotCreateSecondOwner(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	owner, err := acquireCloudDataOwner(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer owner.Close()
	name := owner.lock.statePath + ".writer.lock"
	if err = os.Remove(name); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(name, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err = owner.verify(); err == nil {
		t.Fatal("replaced sidecar was accepted")
	}
	if other, err := acquireCloudDataOwner(dir); !errors.Is(err, errCloudStateWriterBusy) {
		if other != nil {
			_ = other.Close()
		}
		t.Fatalf("sidecar replacement admitted second owner: %v", err)
	}
}

func TestP04DataOwnerSetDeduplicatesPhysicalParent(t *testing.T) {
	root := t.TempDir()
	parent := filepath.Join(root, "parent")
	alias := filepath.Join(root, "alias")
	if err := os.Mkdir(parent, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(parent, alias); err != nil {
		t.Fatal(err)
	}
	first := filepath.Join(parent, "source")
	second := filepath.Join(alias, "destination")
	owners, err := acquireCloudDataOwnerSet(first, second, filepath.Join(alias, "source"))
	if err != nil {
		t.Fatal(err)
	}
	if len(owners) != 2 {
		t.Fatalf("expected two distinct owners, got %d", len(owners))
	}
	t.Cleanup(func() {
		for _, owner := range owners {
			if owner.lock != nil {
				_ = owner.Close()
			}
		}
	})
	if err = owners[0].Close(); err != nil {
		t.Fatal(err)
	}
	if other, err := acquireCloudDataOwner(first); !errors.Is(err, errCloudStateWriterBusy) {
		if other != nil {
			_ = other.Close()
		}
		t.Fatalf("partial group release lost the parent lock: %v", err)
	}
	if err = owners[1].Close(); err != nil {
		t.Fatal(err)
	}
	owner, err := acquireCloudDataOwner(first)
	if err != nil {
		t.Fatalf("full group release retained lock: %v", err)
	}
	if err = owner.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestP04DataOwnerRejectsReplacedParentAndPinsOriginalRead(t *testing.T) {
	root := t.TempDir()
	parent := filepath.Join(root, "parent")
	dir := filepath.Join(parent, "data")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "state.json"), []byte("PUBLIC original"), 0600); err != nil {
		t.Fatal(err)
	}
	owner, err := acquireCloudDataOwner(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer owner.Close()
	pinned, err := owner.openOriginalRead("state.json")
	if err != nil {
		t.Fatal(err)
	}
	defer pinned.Close()
	if err = os.Rename(parent, filepath.Join(root, "old-parent")); err != nil {
		t.Fatal(err)
	}
	if err = os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, "state.json"), []byte("PUBLIC replacement"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = owner.openOriginalRead("state.json"); err == nil {
		t.Fatal("new read accepted replaced parent")
	}
	body, err := io.ReadAll(pinned)
	if err != nil || string(body) != "PUBLIC original" {
		t.Fatalf("opened read followed replacement: %q %v", body, err)
	}
}

func TestP04DataOwnerSetFailureReleasesPartial(t *testing.T) {
	if _, err := acquireCloudDataOwnerSet(); !errors.Is(err, ErrInvalid) {
		t.Fatalf("empty owner set admitted: %v", err)
	}
	root := t.TempDir()
	firstParent := filepath.Join(root, "a")
	secondParent := filepath.Join(root, "b")
	if err := os.Mkdir(firstParent, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(secondParent, 0700); err != nil {
		t.Fatal(err)
	}
	first := filepath.Join(firstParent, "data")
	second := filepath.Join(secondParent, "data")
	blocker, err := acquireCloudDataOwner(second)
	if err != nil {
		t.Fatal(err)
	}
	defer blocker.Close()
	if owners, err := acquireCloudDataOwnerSet(first, second); !errors.Is(err, errCloudStateWriterBusy) || len(owners) != 0 {
		t.Fatalf("partial set should fail: %v owners=%d", err, len(owners))
	}
	owner, err := acquireCloudDataOwner(first)
	if err != nil {
		t.Fatalf("partial owner was not released: %v", err)
	}
	if err = owner.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestP04DataOwnerSnapshotParentReplacementIsUnknown(t *testing.T) {
	root := t.TempDir()
	parent := filepath.Join(root, "parent")
	dir := filepath.Join(parent, "data")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	state := filepath.Join(dir, "state.json")
	if err := os.WriteFile(state, []byte("PUBLIC before"), 0600); err != nil {
		t.Fatal(err)
	}
	owner, err := acquireCloudDataOwner(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer owner.Close()
	if err = owner.replaceOriginalFile("state.json", []byte("PUBLIC normal"), nil); err != nil {
		t.Fatal(err)
	}
	err = owner.replaceOriginalFile("state.json", []byte("PUBLIC candidate"), func() error {
		if e := os.Rename(parent, filepath.Join(root, "old-parent")); e != nil {
			return e
		}
		if e := os.MkdirAll(dir, 0700); e != nil {
			return e
		}
		return os.WriteFile(state, []byte("PUBLIC other"), 0600)
	})
	if !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("publication must be UNKNOWN: %v", err)
	}
	original, err := os.ReadFile(filepath.Join(root, "old-parent", "data", "state.json"))
	if err != nil || string(original) != "PUBLIC candidate" {
		t.Fatalf("original: %q %v", original, err)
	}
	replacement, err := os.ReadFile(state)
	if err != nil || string(replacement) != "PUBLIC other" {
		t.Fatalf("replacement changed: %q %v", replacement, err)
	}
	if err = owner.replaceOriginalFile("state.json", []byte("PUBLIC replay"), nil); err == nil {
		t.Fatal("replaced parent admitted replay")
	}
}

func TestP04DataOwnerSnapshotRejectsLinks(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "state.json")
	target := filepath.Join(dir, "target")
	if err := os.WriteFile(target, []byte("PUBLIC"), 0600); err != nil {
		t.Fatal(err)
	}
	owner, err := acquireCloudDataOwner(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer owner.Close()
	if err = os.Symlink(target, path); err != nil {
		t.Fatal(err)
	}
	if err = owner.replaceOriginalFile("state.json", []byte("new"), nil); !errors.Is(err, ErrInvalid) {
		t.Fatalf("symlink: %v", err)
	}
	if err = os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err = os.Link(target, path); err != nil {
		t.Fatal(err)
	}
	if err = owner.replaceOriginalFile("state.json", []byte("new"), nil); !errors.Is(err, ErrInvalid) {
		t.Fatalf("hardlink: %v", err)
	}
	body, err := os.ReadFile(target)
	if err != nil || string(body) != "PUBLIC" {
		t.Fatalf("target changed: %q %v", body, err)
	}
}

func TestP04DataOwnerWritesRealStateAndPreservesUnknown(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	owner, err := acquireCloudDataOwner(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer owner.Close()
	state := newState()
	if err = saveStateWithOwner(owner, "state.json", &state, nil); err != nil {
		t.Fatal(err)
	}
	loaded, err := loadState(filepath.Join(dir, "state.json"))
	if err != nil || loaded.IntegrityHash == "" || loaded.IntegrityHash != state.IntegrityHash {
		t.Fatalf("normal state integrity: %v", err)
	}
	failure := errors.New("PUBLIC directory sync failure")
	state.Nonces["PUBLIC"] = time.Now().UTC()
	if err = saveStateWithOwner(owner, "state.json", &state, func() error { return failure }); !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, failure) {
		t.Fatalf("post-rename failure: %v", err)
	}
	loaded, err = loadState(filepath.Join(dir, "state.json"))
	if err != nil || loaded.IntegrityHash != state.IntegrityHash {
		t.Fatalf("candidate is not the same snapshot: %v", err)
	}
}
