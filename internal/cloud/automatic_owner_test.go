package cloud

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestP04AutomaticOwnerProcessKillAndCold(t *testing.T) {
	if os.Getenv("P04_AUTO_OWNER_CHILD") == "1" {
		path := os.Getenv("P04_AUTO_OWNER_STATE")
		s, err := New(Config{StatePath: path})
		if err != nil {
			os.Exit(31)
		}
		if _, err = s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")}); err != nil {
			os.Exit(32)
		}
		fmt.Println("PUBLIC_AUTO_HELD")
		_, _ = io.Copy(io.Discard, os.Stdin)
		os.Exit(33)
	}
	dir := filepath.Join(t.TempDir(), "data")
	path := filepath.Join(dir, "state.json")
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestP04AutomaticOwnerProcessKillAndCold$")
	cmd.Env = []string{"P04_AUTO_OWNER_CHILD=1", "P04_AUTO_OWNER_STATE=" + path}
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
	if err != nil || line != "PUBLIC_AUTO_HELD\n" {
		t.Fatalf("original not held: %q %v", line, err)
	}
	if other, err := New(Config{StatePath: path}); !errors.Is(err, errCloudStateWriterBusy) {
		if other != nil {
			_ = other.Close()
		}
		t.Fatalf("second New admitted: %v", err)
	}
	if _, err = ObserveOriginalPendingCommit(path); !errors.Is(err, errCloudStateWriterBusy) {
		t.Fatalf("read-only observer bypassed live owner: %v", err)
	}
	if err = cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = cmd.Wait()
	s, err := New(Config{StatePath: path})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	objects, err := s.List(p04Owner, ListOptions{Product: "cloud"})
	if err != nil || len(objects) != 1 || objects[0].Name != "PUBLIC" {
		t.Fatalf("cold original: %+v %v", objects, err)
	}
}

func TestP04AutomaticOwnerInitialUnknownCold(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	path := filepath.Join(dir, "state.json")
	failure := errors.New("PUBLIC initial publication failure")
	calls := 0
	_, err := New(Config{StatePath: path, stateDirectorySync: func(string) error {
		calls++
		if calls == 2 {
			return failure
		}
		return nil
	}})
	if !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, failure) {
		t.Fatalf("initial UNKNOWN: %v calls=%d", err, calls)
	}
	beforeState, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	beforeJournal, err := os.ReadFile(path + ".object-commit")
	if err != nil {
		t.Fatal(err)
	}
	observed, err := ObserveOriginalPendingCommit(path)
	if err != nil || observed.Action != "state.initialize" || observed.Outcome != "COMMITTED" {
		t.Fatalf("original observation: %+v %v", observed, err)
	}
	afterState, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(beforeState, afterState) {
		t.Fatalf("observation changed snapshot: %v", err)
	}
	afterJournal, err := os.ReadFile(path + ".object-commit")
	if err != nil || !bytes.Equal(beforeJournal, afterJournal) {
		t.Fatalf("observation changed journal: %v", err)
	}
	s, err := New(Config{StatePath: path})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if _, err = s.Usage(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("cold pending bypass: %v", err)
	}
	recovered, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || recovered.Action != "state.initialize" || recovered.Outcome != "COMMITTED" {
		t.Fatalf("original recovery: %+v %v", recovered, err)
	}
}

func TestP04AutomaticOwnerInitialNotAppliedDoesNotReinitialize(t *testing.T) {
	path := filepath.Join(t.TempDir(), "data", "state.json")
	failure := errors.New("PUBLIC before snapshot")
	_, err := New(Config{StatePath: path, stateDirectorySync: func(string) error { return failure }})
	if !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, failure) {
		t.Fatalf("initial before snapshot: %v", err)
	}
	journal, err := os.ReadFile(path + ".object-commit")
	if err != nil {
		t.Fatal(err)
	}
	observed, err := ObserveOriginalPendingCommit(path)
	if err != nil || observed.Action != "state.initialize" || observed.Outcome != "NOT_APPLIED" {
		t.Fatalf("original observation: %+v %v", observed, err)
	}
	if _, err = New(Config{StatePath: path}); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("pending was treated as fresh: %v", err)
	}
	if _, err = os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("snapshot was created: %v", err)
	}
	after, err := os.ReadFile(path + ".object-commit")
	if err != nil || !bytes.Equal(journal, after) {
		t.Fatalf("original journal changed: %v", err)
	}
}

func TestP04AutomaticOwnerLegacyPendingObserveNotApplied(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "state.json")
	if err := writeLegacyState(path, 2, newState()); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var state persistentState
	if err = json.Unmarshal(before, &state); err != nil {
		t.Fatal(err)
	}
	f, err := openObjectIntent(path+".object-commit", true)
	if err != nil {
		t.Fatal(err)
	}
	err = writeObjectIntent(f, objectCommitIntent{Version: 1, State: "pending", Action: "schema.migrate", Previous: state.IntegrityHash, Integrity: strings.Repeat("b", 64)})
	closeErr := f.Close()
	if err != nil || closeErr != nil {
		t.Fatalf("original intent: %v %v", err, closeErr)
	}
	journal, err := os.ReadFile(path + ".object-commit")
	if err != nil {
		t.Fatal(err)
	}
	first, err := ObserveOriginalPendingCommit(path)
	if err != nil || first.Outcome != "NOT_APPLIED" {
		t.Fatalf("read-only observation before New: %+v %v", first, err)
	}
	sidecar := filepath.Join(filepath.Dir(dir), "."+filepath.Base(dir)+".ynx-cloud-owner.writer.lock")
	if _, err = os.Lstat(sidecar); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("observation created sidecar: %v", err)
	}
	if _, err = New(Config{StatePath: path}); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("pending migration accepted: %v", err)
	}
	observed, err := ObserveOriginalPendingCommit(path)
	if err != nil || observed.Action != "schema.migrate" || observed.Outcome != "NOT_APPLIED" {
		t.Fatalf("legacy observation: %+v %v", observed, err)
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatalf("legacy state changed: %v", err)
	}
	afterJournal, err := os.ReadFile(path + ".object-commit")
	if err != nil || !bytes.Equal(journal, afterJournal) {
		t.Fatalf("legacy journal changed: %v", err)
	}
	if _, err = os.Lstat(path + ".v2.bak"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("pending migration wrote backup: %v", err)
	}
}

func TestP04AutomaticOwnerMigrationUnknownCold(t *testing.T) {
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
	failure := errors.New("PUBLIC migration publication failure")
	calls := 0
	_, err = New(Config{StatePath: path, stateDirectorySync: func(string) error {
		calls++
		if calls == 3 {
			return failure
		}
		return nil
	}})
	if !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, failure) {
		t.Fatalf("migration UNKNOWN: %v calls=%d", err, calls)
	}
	observed, err := ObserveOriginalPendingCommit(path)
	if err != nil || observed.Action != "schema.migrate" || observed.Outcome != "COMMITTED" {
		t.Fatalf("original observation: %+v %v", observed, err)
	}
	s, err := New(Config{StatePath: path})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if _, err = s.Usage(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("cold pending bypass: %v", err)
	}
	recovered, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || recovered.Action != "schema.migrate" || recovered.Outcome != "COMMITTED" {
		t.Fatalf("migration recovery: %+v %v", recovered, err)
	}
	backup, err := os.ReadFile(path + ".v2.bak")
	if err != nil || !bytes.Equal(backup, original) {
		t.Fatalf("original backup: %v", err)
	}
}

func TestP04AutomaticOwnerBackupWaitsForOriginalClose(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "data")
	dest := filepath.Join(root, "backup")
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")}); err != nil {
		t.Fatal(err)
	}
	if _, err = CreateRecoveryBackup(dir, dest, "PUBLIC", time.Now()); !errors.Is(err, errCloudStateWriterBusy) {
		t.Fatalf("live backup: %v", err)
	}
	if _, err = os.Lstat(dest); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("live backup created destination: %v", err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	manifest, err := CreateRecoveryBackup(dir, dest, "PUBLIC", time.Now())
	if err != nil || len(manifest.Files) == 0 {
		t.Fatalf("closed backup: %+v %v", manifest, err)
	}
	verified, err := VerifyRecoveryBackup(dest)
	if err != nil || len(verified.Files) != len(manifest.Files) {
		t.Fatalf("verified backup: %+v %v", verified, err)
	}
}

func TestP04AutomaticOwnerRecoveryAndRollbackSameOwnership(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "data")
	backup := filepath.Join(root, "backup")
	restored := filepath.Join(root, "restored")
	rollback := filepath.Join(root, "rollback.json")
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")}); err != nil {
		t.Fatal(err)
	}
	if err = RollbackStateToV1(filepath.Join(dir, "state.json"), rollback); !errors.Is(err, errCloudStateWriterBusy) {
		t.Fatalf("live rollback: %v", err)
	}
	if _, err = os.Lstat(rollback); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("live rollback created output: %v", err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	manifest, err := CreateRecoveryBackup(dir, backup, "PUBLIC", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	got, err := RestoreRecoveryBackup(backup, restored)
	if err != nil || len(got.Files) != len(manifest.Files) {
		t.Fatalf("restore: %+v %v", got, err)
	}
	if _, err = RestoreRecoveryBackup(backup, restored); err == nil {
		t.Fatal("restore overwrote destination")
	}
	reopened, err := New(Config{StatePath: filepath.Join(restored, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	objects, err := reopened.List(p04Owner, ListOptions{Product: "cloud"})
	if err != nil || len(objects) != 1 || objects[0].Name != "PUBLIC" {
		t.Fatalf("restored object: %+v %v", objects, err)
	}
	if err = reopened.Close(); err != nil {
		t.Fatal(err)
	}
	if err = RollbackStateToV1(filepath.Join(dir, "state.json"), rollback); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(rollback)
	if err != nil {
		t.Fatal(err)
	}
	var legacy persistentState
	if json.Unmarshal(raw, &legacy) != nil || legacy.SchemaVersion != 1 || !verifyStoredState(raw, legacy) {
		t.Fatal("rollback integrity")
	}
	if err = RollbackStateToV1(filepath.Join(dir, "state.json"), rollback); err == nil {
		t.Fatal("rollback overwrote destination")
	}
}

func TestP04AutomaticOwnerRejectsCallAfterParentReplacement(t *testing.T) {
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
	owner := s.stateOwner
	t.Cleanup(func() {
		if owner.lock != nil {
			_ = owner.Close()
		}
	})
	if err = os.Rename(parent, filepath.Join(root, "original")); err != nil {
		t.Fatal(err)
	}
	if err = os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")}); err == nil {
		t.Fatal("replaced parent admitted new call")
	}
	if _, err = os.Lstat(filepath.Join(dir, "objects")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("replacement received object data: %v", err)
	}
}

func TestP04AutomaticOwnerParentReplacementDuringCreate(t *testing.T) {
	root := t.TempDir()
	parent := filepath.Join(root, "parent")
	dir := filepath.Join(parent, "data")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	scanner := &publicHeldScanner{started: make(chan struct{}), release: make(chan struct{})}
	var release sync.Once
	t.Cleanup(func() { release.Do(func() { close(scanner.release) }) })
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), Scanner: scanner})
	if err != nil {
		t.Fatal(err)
	}
	owner := s.stateOwner
	t.Cleanup(func() {
		if owner.lock != nil {
			_ = owner.Close()
		}
	})
	done := make(chan error, 1)
	go func() {
		_, e := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
		done <- e
	}()
	select {
	case <-scanner.started:
	case <-time.After(5 * time.Second):
		t.Fatal("scanner did not enter")
	}
	if err = os.Rename(parent, filepath.Join(root, "original")); err != nil {
		t.Fatal(err)
	}
	if err = os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	release.Do(func() { close(scanner.release) })
	if err = <-done; err == nil {
		t.Fatal("replaced parent committed")
	}
	if _, err = os.Lstat(filepath.Join(dir, "objects")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("replacement received object data: %v", err)
	}
}

func TestP04AutomaticOwnerParentReplacementAfterBlobRootOpened(t *testing.T) {
	root := t.TempDir()
	parent := filepath.Join(root, "parent")
	dir := filepath.Join(parent, "data")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	entered, resume := make(chan struct{}), make(chan struct{})
	var once, release sync.Once
	t.Cleanup(func() { release.Do(func() { close(resume) }) })
	local := LocalObjectStore{Root: filepath.Join(dir, "objects"), directorySync: func(string) error {
		once.Do(func() { close(entered); <-resume })
		return nil
	}}
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectStore: local})
	if err != nil {
		t.Fatal(err)
	}
	owner := s.stateOwner
	t.Cleanup(func() {
		if owner.lock != nil {
			_ = owner.Close()
		}
	})
	done := make(chan error, 1)
	go func() {
		_, e := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
		done <- e
	}()
	select {
	case <-entered:
	case <-time.After(5 * time.Second):
		t.Fatal("original blob root not entered")
	}
	if err = os.Rename(parent, filepath.Join(root, "original")); err != nil {
		t.Fatal(err)
	}
	if err = os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	release.Do(func() { close(resume) })
	if err = <-done; err == nil {
		t.Fatal("replaced parent committed")
	}
	if _, err = os.Lstat(filepath.Join(dir, "objects")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("replacement received object data: %v", err)
	}
}

func TestP04AutomaticOwnerRejectsForeignBlobDeletion(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	object, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	version := s.state.Versions[object.ID][0]
	rel, err := filepath.Rel(s.cfg.ObjectDir, version.BlobPath)
	if err != nil {
		t.Fatal(err)
	}
	foreign := filepath.Join(t.TempDir(), "foreign", rel)
	if _, err = s.cfg.ObjectStore.Get(context.Background(), foreign, version.Hash); !errors.Is(err, ErrDenied) {
		t.Fatalf("foreign read accepted: %v", err)
	}
	if err = s.cfg.ObjectStore.Delete(context.Background(), foreign, version.Hash); !errors.Is(err, ErrDenied) {
		t.Fatalf("foreign deletion accepted: %v", err)
	}
	if _, body, err := s.Content(p04Owner, object.ID, 1); err != nil || string(body) != "PUBLIC" {
		t.Fatalf("original blob changed: %q %v", body, err)
	}
}

func TestP04AutomaticOwnerRestoredReadDoesNotUseOriginalDirectory(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "data")
	backup := filepath.Join(root, "backup")
	restored := filepath.Join(root, "restored")
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	object, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err = CreateRecoveryBackup(dir, backup, "PUBLIC", time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err = RestoreRecoveryBackup(backup, restored); err != nil {
		t.Fatal(err)
	}
	if err = os.Rename(dir, filepath.Join(root, "original-preserved")); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(Config{StatePath: filepath.Join(restored, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if _, body, err := reopened.Content(p04Owner, object.ID, 1); err != nil || string(body) != "PUBLIC" {
		t.Fatalf("restored original content: %q %v", body, err)
	}
}

func TestP04AutomaticOwnerRestoredDeletionKeepsOriginalDirectory(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "data")
	backup := filepath.Join(root, "backup")
	restored := filepath.Join(root, "restored")
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	object, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	ref := s.state.Versions[object.ID][0].BlobPath
	rel, err := filepath.Rel(dir, ref)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err = CreateRecoveryBackup(dir, backup, "PUBLIC", time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err = RestoreRecoveryBackup(backup, restored); err != nil {
		t.Fatal(err)
	}
	preserved := filepath.Join(root, "original-preserved")
	if err = os.Rename(dir, preserved); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(Config{StatePath: filepath.Join(restored, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	version := reopened.state.Versions[object.ID][0]
	objectRel, err := filepath.Rel(filepath.Join(dir, "objects"), version.BlobPath)
	if err != nil {
		t.Fatal(err)
	}
	foreign := filepath.Join(root, "unbound", objectRel)
	if err = reopened.cfg.ObjectStore.Delete(context.Background(), foreign, version.Hash); !errors.Is(err, ErrDenied) {
		t.Fatalf("unbound restored deletion: %v", err)
	}
	if _, err = reopened.SetTrash(p04Owner, object.ID, true); err != nil {
		t.Fatal(err)
	}
	if err = reopened.DeleteObject(p04Owner, object.ID); err != nil {
		t.Fatalf("restored deletion: %v", err)
	}
	if _, err = os.Lstat(filepath.Join(restored, rel)); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("restored blob retained: %v", err)
	}
	if body, err := os.ReadFile(filepath.Join(preserved, rel)); err != nil || string(body) != "PUBLIC" {
		t.Fatalf("preserved original changed: %q %v", body, err)
	}
}

func TestP04AutomaticOwnerRepeatedRestoreKeepsBothRootBindings(t *testing.T) {
	root := t.TempDir()
	first := filepath.Join(root, "first")
	backup1 := filepath.Join(root, "backup1")
	second := filepath.Join(root, "second")
	backup2 := filepath.Join(root, "backup2")
	third := filepath.Join(root, "third")
	s, err := New(Config{StatePath: filepath.Join(first, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	a, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC-a", Content: []byte("PUBLIC-a")})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err = CreateRecoveryBackup(first, backup1, "PUBLIC", time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err = RestoreRecoveryBackup(backup1, second); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(second, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	b, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC-b", Content: []byte("PUBLIC-b")})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err = CreateRecoveryBackup(second, backup2, "PUBLIC", time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err = RestoreRecoveryBackup(backup2, third); err != nil {
		t.Fatal(err)
	}
	if err = os.Rename(first, filepath.Join(root, "preserved-first")); err != nil {
		t.Fatal(err)
	}
	if err = os.Rename(second, filepath.Join(root, "preserved-second")); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(third, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	for _, obj := range []Object{a, b} {
		if _, body, err := s.Content(p04Owner, obj.ID, 1); err != nil || string(body) != obj.Name {
			t.Fatalf("restored content %s: %q %v", obj.Name, body, err)
		}
		if _, err = s.SetTrash(p04Owner, obj.ID, true); err != nil {
			t.Fatal(err)
		}
		if err = s.DeleteObject(p04Owner, obj.ID); err != nil {
			t.Fatalf("restored deletion %s: %v", obj.Name, err)
		}
	}
}

func TestP04AutomaticOwnerRecoveryManifestV1Compatibility(t *testing.T) {
	root := t.TempDir()
	dir, backup := filepath.Join(root, "data"), filepath.Join(root, "backup")
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err = CreateRecoveryBackup(dir, backup, "PUBLIC", time.Now()); err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(filepath.Join(backup, "recovery-manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	// This is the original v1 wire schema and strict decoding policy.
	var original struct {
		Schema          string         `json:"schema"`
		CreatedAt       string         `json:"createdAt"`
		StorageBoundary string         `json:"storageBoundary"`
		Files           []RecoveryFile `json:"files"`
	}
	decoder := json.NewDecoder(f)
	decoder.DisallowUnknownFields()
	if err = decoder.Decode(&original); err != nil {
		t.Fatalf("original v1 decoder: %v", err)
	}
	if original.Schema != "ynx-cloud-recovery/v1" || len(original.Files) == 0 {
		t.Fatalf("invalid original v1: %+v", original)
	}
	if err = decoder.Decode(&struct{}{}); err != io.EOF {
		t.Fatalf("trailing data: %v", err)
	}
}

func TestP04AutomaticOwnerLegacyBackupRestoresRecordedBlob(t *testing.T) {
	root := t.TempDir()
	dir, backup, restored := filepath.Join(root, "data"), filepath.Join(root, "backup"), filepath.Join(root, "restored")
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	object, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	manifest, err := CreateRecoveryBackup(dir, backup, "PUBLIC", time.Now())
	if err != nil {
		t.Fatal(err)
	}
	// Accept backups produced by the briefly emitted extension without using
	// that field as authority for the restored original object root.
	raw, err := json.Marshal(recoveryManifestInput{RecoveryManifest: manifest, ObjectRootDigest: strings.Repeat("a", 64)})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(backup, "recovery-manifest.json"), raw, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = VerifyRecoveryBackup(backup); err != nil {
		t.Fatalf("verify extended v1 backup: %v", err)
	}
	if _, err = RestoreRecoveryBackup(backup, restored); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(filepath.Join(restored, ".ynx-cloud-restore-roots", strings.Repeat("a", 64))); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("manifest extension granted an unrecorded root: %v", err)
	}
	if err = os.Rename(dir, filepath.Join(root, "preserved")); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(restored, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if _, body, err := s.Content(p04Owner, object.ID, 1); err != nil || string(body) != "PUBLIC" {
		t.Fatalf("legacy restored original: %q %v", body, err)
	}
	if _, err = s.SetTrash(p04Owner, object.ID, true); err != nil {
		t.Fatal(err)
	}
	if err = s.DeleteObject(p04Owner, object.ID); err != nil {
		t.Fatalf("legacy restored deletion: %v", err)
	}
}
