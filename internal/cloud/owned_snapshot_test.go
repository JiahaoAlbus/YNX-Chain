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

func TestP04OwnedServiceSnapshotKilledColdUnknown(t *testing.T) {
	if os.Getenv("P04_OWNED_SERVICE_CHILD") == "1" {
		dir := os.Getenv("P04_OWNED_SERVICE_DIR")
		owner, err := acquireCloudDataOwner(dir)
		if err != nil {
			os.Exit(31)
		}
		s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), stateOwner: owner})
		if err != nil {
			os.Exit(32)
		}
		obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
		if err != nil {
			os.Exit(33)
		}
		s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC lost sync") }
		if _, err = s.SetStar(p04Owner, obj.ID, true); !errors.Is(err, errObjectCommitUnknown) {
			os.Exit(34)
		}
		fmt.Println("PUBLIC_SERVICE_HELD", obj.ID)
		_, _ = io.Copy(io.Discard, os.Stdin)
		os.Exit(35)
	}
	dir := filepath.Join(t.TempDir(), "data")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestP04OwnedServiceSnapshotKilledColdUnknown$")
	cmd.Env = []string{"P04_OWNED_SERVICE_CHILD=1", "P04_OWNED_SERVICE_DIR=" + dir}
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
	fields := strings.Fields(line)
	if err != nil || len(fields) != 2 || fields[0] != "PUBLIC_SERVICE_HELD" {
		t.Fatalf("child not held: %q %v", line, err)
	}
	if second, e := acquireCloudDataOwner(dir); !errors.Is(e, errCloudStateWriterBusy) {
		if second != nil {
			_ = second.Close()
		}
		t.Fatalf("second service owner admitted: %v", e)
	}
	if err = cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = cmd.Wait()
	owner, err := acquireCloudDataOwner(dir)
	if err != nil {
		t.Fatal(err)
	}
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), stateOwner: owner})
	if err != nil {
		_ = owner.Close()
		t.Fatal(err)
	}
	defer s.Close()
	if _, err = s.SetStar(p04Owner, fields[1], false); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("cold pending bypass: %v", err)
	}
	observation, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || observation.Outcome != "COMMITTED" || observation.Action != "object.star" {
		t.Fatalf("cold original: %+v %v", observation, err)
	}
	object, err := s.Get(p04Owner, fields[1])
	if err != nil || !object.Starred {
		t.Fatalf("cold original object: %+v %v", object, err)
	}
}

func TestP04OwnedServiceSnapshotNewCloseDrainsBorrow(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	owner, err := acquireCloudDataOwner(dir)
	if err != nil {
		t.Fatal(err)
	}
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), stateOwner: owner})
	if err != nil {
		_ = owner.Close()
		t.Fatal(err)
	}
	release, err := s.beginStateCall()
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); !errors.Is(err, ErrOriginalPrivateHostChildrenRetained) {
		t.Fatalf("active borrow close: %v", err)
	}
	if other, err := acquireCloudDataOwner(dir); !errors.Is(err, errCloudStateWriterBusy) {
		if other != nil {
			_ = other.Close()
		}
		t.Fatalf("owner released before borrow: %v", err)
	}
	release()
	if err = s.Close(); err != nil {
		t.Fatalf("drained close: %v", err)
	}
	other, err := acquireCloudDataOwner(dir)
	if err != nil {
		t.Fatalf("owner retained after close: %v", err)
	}
	if err = other.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestP04OwnedServiceSnapshotRejectsReusedHolder(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	owner, err := acquireCloudDataOwner(dir)
	if err != nil {
		t.Fatal(err)
	}
	cfg := Config{StatePath: filepath.Join(dir, "state.json"), stateOwner: owner}
	first, err := New(cfg)
	if err != nil {
		_ = owner.Close()
		t.Fatal(err)
	}
	defer first.Close()
	before, err := os.ReadFile(cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	if second, err := New(cfg); !errors.Is(err, errCloudStateWriterBusy) {
		if second != nil {
			_ = second.Close()
		}
		t.Fatalf("same holder admitted another service: %v", err)
	}
	after, err := os.ReadFile(cfg.StatePath)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatalf("duplicate changed original: %v", err)
	}
}

func TestP04OwnedServiceSnapshotConcurrentHolderClaim(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	owner, err := acquireCloudDataOwner(dir)
	if err != nil {
		t.Fatal(err)
	}
	cfg := Config{StatePath: filepath.Join(dir, "state.json"), stateOwner: owner}
	type result struct {
		service *Service
		err     error
	}
	start := make(chan struct{})
	done := make(chan result, 2)
	for i := 0; i < 2; i++ {
		go func() { <-start; service, err := New(cfg); done <- result{service, err} }()
	}
	close(start)
	var winner *Service
	for i := 0; i < 2; i++ {
		got := <-done
		if got.err == nil && got.service != nil && winner == nil {
			winner = got.service
			continue
		}
		if !errors.Is(got.err, errCloudStateWriterBusy) {
			t.Errorf("other holder claim: %v", got.err)
		}
	}
	if winner == nil {
		_ = owner.Close()
		t.Fatal("no service acquired original holder")
	}
	if err = winner.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestP04OwnedServiceSnapshotJournalColdUnknown(t *testing.T) {
	s := p04Service(t)
	object := p04File(t, s, p04Owner)
	cfg := s.cfg
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	owner, err := acquireCloudDataOwner(filepath.Dir(s.cfg.StatePath))
	if err != nil {
		t.Fatal(err)
	}
	cfg.stateOwner = owner
	s, err = New(cfg)
	if err != nil {
		_ = owner.Close()
		t.Fatal(err)
	}
	if _, err = s.SetStar(p04Owner, object.ID, true); err != nil {
		t.Fatalf("owned service normal commit: %v", err)
	}
	failure := errors.New("PUBLIC owner publication failure")
	s.cfg.stateDirectorySync = func(string) error { return failure }
	if _, err = s.SetStar(p04Owner, object.ID, false); !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, failure) {
		t.Fatalf("original owner unknown: %v", err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	cfg = s.cfg
	cfg.stateDirectorySync = nil
	owner, err = acquireCloudDataOwner(filepath.Dir(cfg.StatePath))
	if err != nil {
		t.Fatal(err)
	}
	cfg.stateOwner = owner
	reopened, err := New(cfg)
	if err != nil {
		_ = owner.Close()
		t.Fatal(err)
	}
	defer reopened.Close()
	if _, err = reopened.SetStar(p04Owner, object.ID, true); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("cold owner escaped pending journal: %v", err)
	}
	observed, err := reopened.ReconcileObjectCommit(context.Background())
	if err != nil || observed.Action != "object.star" || observed.Outcome != "COMMITTED" {
		t.Fatalf("cold original journal: %+v %v", observed, err)
	}
	got, err := reopened.Get(p04Owner, object.ID)
	if err != nil || got.Starred {
		t.Fatalf("reconciled original state: %+v %v", got, err)
	}
}

func TestP04OwnedServiceSnapshotParentReplacementDoesNotRedirect(t *testing.T) {
	root := t.TempDir()
	parent := filepath.Join(root, "parent")
	dir := filepath.Join(parent, "data")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	object := p04File(t, s, p04Owner)
	cfg := s.cfg
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	owner, err := acquireCloudDataOwner(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer owner.Close()
	cfg.stateOwner = owner
	s, err = New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	s.cfg.stateDirectorySync = func(string) error {
		if e := os.Rename(parent, filepath.Join(root, "old-parent")); e != nil {
			return e
		}
		if e := os.MkdirAll(dir, 0700); e != nil {
			return e
		}
		return os.WriteFile(filepath.Join(dir, "state.json"), []byte("PUBLIC replacement"), 0600)
	}
	if _, err = s.SetStar(p04Owner, object.ID, true); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("replaced owner should be UNKNOWN: %v", err)
	}
	body, err := os.ReadFile(filepath.Join(dir, "state.json"))
	if err != nil || string(body) != "PUBLIC replacement" {
		t.Fatalf("replacement was modified: %q %v", body, err)
	}
	f, err := openObjectIntent(filepath.Join(root, "old-parent", "data", "state.json.object-commit"), false)
	if err != nil {
		t.Fatal(err)
	}
	intent, readErr := readObjectIntent(f)
	closeErr := f.Close()
	if readErr != nil || closeErr != nil || intent.State != "pending" || intent.Action != "object.star" {
		t.Fatalf("original journal lost: %+v %v %v", intent, readErr, closeErr)
	}
}
