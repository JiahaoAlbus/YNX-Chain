package cloud

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestP04WriterLockProcess(t *testing.T) {
	if os.Getenv("P04_PUBLIC_WRITER_HELPER") == "1" {
		lock, err := acquireCloudStateWriterLock(os.Getenv("P04_PUBLIC_STATE_PATH"))
		if err != nil {
			os.Exit(31)
		}
		_ = lock
		fmt.Println("PUBLIC_LOCK_HELD")
		_, _ = io.Copy(io.Discard, os.Stdin)
		os.Exit(0)
	}
	path := filepath.Join(t.TempDir(), "state.json")
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(executable, "-test.run=^TestP04WriterLockProcess$")
	cmd.Env = []string{"P04_PUBLIC_WRITER_HELPER=1", "P04_PUBLIC_STATE_PATH=" + path}
	input, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	defer input.Close()
	output, err := cmd.StdoutPipe()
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
	line, err := bufio.NewReader(output).ReadString('\n')
	if err != nil || line != "PUBLIC_LOCK_HELD\n" {
		t.Fatalf("child did not hold original lock: %v", err)
	}
	if lock, err := acquireCloudStateWriterLock(path); !errors.Is(err, errCloudStateWriterBusy) {
		if lock != nil {
			_ = lock.Close()
		}
		t.Fatalf("second process admitted: %v", err)
	}
	if err = cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = cmd.Wait()
	lock, err := acquireCloudStateWriterLock(path)
	if err != nil {
		t.Fatalf("crash did not release lock: %v", err)
	}
	if err = lock.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Lstat(path + ".writer.lock"); err != nil {
		t.Fatal("sidecar was removed", err)
	}
}

func TestP04WriterLockRejectsAliasesAndUnsafeInodes(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	if err := os.WriteFile(path, []byte("PUBLIC"), 0600); err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(dir, "alias.json")
	if err := os.Link(path, alias); err != nil {
		t.Fatal(err)
	}
	if _, err := acquireCloudStateWriterLock(path); !errors.Is(err, ErrInvalid) {
		t.Fatalf("hard-linked state accepted: %v", err)
	}
	if err := os.Remove(alias); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(path, alias); err != nil {
		t.Fatal(err)
	}
	if _, err := acquireCloudStateWriterLock(alias); !errors.Is(err, ErrInvalid) {
		t.Fatalf("symlinked state accepted: %v", err)
	}
	if err := os.Symlink(path, path+".writer.lock"); err != nil {
		t.Fatal(err)
	}
	if _, err := acquireCloudStateWriterLock(path); err == nil {
		t.Fatal("symlinked lock accepted")
	}
}

func TestP04WriterLockParentAliasUsesSamePhysicalLock(t *testing.T) {
	root := t.TempDir()
	real := filepath.Join(root, "real")
	alias := filepath.Join(root, "alias")
	if err := os.Mkdir(real, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(real, alias); err != nil {
		t.Fatal(err)
	}
	lock, err := acquireCloudStateWriterLock(filepath.Join(real, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	if second, err := acquireCloudStateWriterLock(filepath.Join(alias, "state.json")); !errors.Is(err, errCloudStateWriterBusy) {
		if second != nil {
			_ = second.Close()
		}
		t.Fatalf("parent alias bypassed: %v", err)
	}
}

func TestP04WriterLockDetectsReplacedSidecar(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	lock, err := acquireCloudStateWriterLock(path)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Close()
	if err = lock.verify(); err != nil {
		t.Fatal(err)
	}
	if err = os.Remove(path + ".writer.lock"); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(path+".writer.lock", nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err = lock.verify(); err == nil {
		t.Fatal("replaced sidecar was not detected")
	}
}

func TestP04WriterLockUsageDoesNotOverwriteUnknownSnapshot(t *testing.T) {
	s := p04Service(t)
	o := p04File(t, s, p04Owner)
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC directory sync failure") }
	if _, err := s.SetStar(p04Owner, o.ID, true); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("expected UNKNOWN: %v", err)
	}
	before, err := os.ReadFile(s.cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Usage(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("usage bypassed UNKNOWN: %v", err)
	}
	after, err := os.ReadFile(s.cfg.StatePath)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("usage changed unknown original snapshot")
	}
}
