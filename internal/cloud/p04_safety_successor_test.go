package cloud

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestP04DirectPublicEntryRequiresIsolation(t *testing.T) {
	s, provider, request, body := directOnceFixture(t)
	before, err := os.ReadFile(s.cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	_, _, err = s.InitiateDirectUploadOnce(context.Background(), p04Owner, directRequest, request, int64(len(body)), hashBytes(body))
	if !errors.Is(err, ErrDirectInitiationUnavailable) || provider.count() != 0 {
		t.Fatalf("unqualified public call entered provider: err=%v calls=%d", err, provider.count())
	}
	after, err := os.ReadFile(s.cfg.StatePath)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatalf("public rejection changed original state: %v", err)
	}
	if _, err = s.GetDirectInitiation(p04Owner, directRequest); !errors.Is(err, ErrNotFound) {
		t.Fatalf("public rejection created operation: %v", err)
	}
}

func TestP04RecoveryExplicitStateName(t *testing.T) {
	root := t.TempDir()
	dir, backup, restored := filepath.Join(root, "data"), filepath.Join(root, "backup"), filepath.Join(root, "restored")
	name := "custom-state.json"
	s, err := New(Config{StatePath: filepath.Join(dir, name)})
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
	before, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		t.Fatal(err)
	}
	var snapshot struct {
		Integrity string `json:"integrityHash"`
	}
	if err = json.Unmarshal(before, &snapshot); err != nil {
		t.Fatal(err)
	}
	journal, err := json.Marshal(map[string]any{"version": 1, "state": "pending", "action": "PUBLIC.original", "previous": snapshot.Integrity, "integrity": strings.Repeat("a", 64)})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, name+".object-commit"), journal, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = CreateRecoveryBackup(dir, backup, "PUBLIC", time.Now()); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"", "../custom-state.json", "other.json", "recovery-manifest.json"} {
		dest := filepath.Join(root, "rejected-"+hashBytes([]byte(bad)))
		if _, err = RestoreRecoveryBackupWithStateFile(backup, dest, bad); err == nil {
			t.Fatalf("accepted state name %q", bad)
		}
		if _, err = os.Stat(dest); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("published rejected restore %q: %v", bad, err)
		}
	}
	if _, err = RestoreRecoveryBackupWithStateFile(backup, restored, name); err != nil {
		t.Fatal(err)
	}
	restoredJournal, err := os.ReadFile(filepath.Join(restored, name+".object-commit"))
	if err != nil || !bytes.Equal(journal, restoredJournal) {
		t.Fatalf("pending journal changed: %v", err)
	}
	observation, err := ObserveOriginalPendingCommit(filepath.Join(restored, name))
	if err != nil || observation.Outcome != "NOT_APPLIED" {
		t.Fatalf("pending observation: %#v %v", observation, err)
	}
	if err = os.Rename(dir, filepath.Join(root, "preserved")); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(restored, name)})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if _, data, err := s.Content(p04Owner, object.ID, 1); err != nil || string(data) != "PUBLIC" {
		t.Fatalf("restored custom state: %q %v", data, err)
	}
	if data, err := os.ReadFile(filepath.Join(restored, name+".object-commit")); err != nil || !bytes.Equal(data, journal) {
		t.Fatalf("cold open changed pending journal: %v", err)
	}
}

func TestP04RestoredCustomStateRejectsDefaultInitialization(t *testing.T) {
	root := t.TempDir()
	source, backup, dest := filepath.Join(root, "source"), filepath.Join(root, "backup"), filepath.Join(root, "dest")
	name := "original-custom.json"
	s, err := New(Config{StatePath: filepath.Join(source, name)})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	state, err := os.ReadFile(filepath.Join(source, name))
	if err != nil {
		t.Fatal(err)
	}
	var snapshot struct {
		Integrity string `json:"integrityHash"`
	}
	if err = json.Unmarshal(state, &snapshot); err != nil {
		t.Fatal(err)
	}
	journal, err := json.Marshal(map[string]any{"version": 1, "state": "pending", "action": "PUBLIC.original", "previous": snapshot.Integrity, "integrity": strings.Repeat("a", 64)})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(source, name+".object-commit"), journal, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = CreateRecoveryBackup(source, backup, "PUBLIC", time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err = RestoreRecoveryBackup(backup, filepath.Join(root, "wrong-restore")); err == nil {
		t.Fatal("default restore accepted a backup without the default original")
	}
	if _, err = os.Lstat(filepath.Join(root, "wrong-restore")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("wrong restore was published: %v", err)
	}
	if _, err = RestoreRecoveryBackupWithStateFile(backup, dest, name); err != nil {
		t.Fatal(err)
	}
	if wrong, err := New(Config{StatePath: filepath.Join(dest, "state.json")}); err == nil {
		_ = wrong.Close()
		t.Fatal("default startup initialized a new state beside original pending")
	}
	if _, err = os.Lstat(filepath.Join(dest, "state.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("default state published: %v", err)
	}
	// Even if another valid state and journal are later present, readback and
	// rollback must not silently select them over the restored original.
	if err = os.WriteFile(filepath.Join(dest, "state.json"), state, 0600); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dest, "state.json.object-commit"), journal, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = ObserveOriginalPendingCommit(filepath.Join(dest, "state.json")); err == nil {
		t.Fatal("observed a different state")
	}
	if err = os.WriteFile(filepath.Join(dest, "state.json.object-commit"), []byte(`{"version":1,"state":"clear"}`), 0600); err != nil {
		t.Fatal(err)
	}
	rollback := filepath.Join(root, "wrong-rollback.json")
	if err = RollbackStateToV1(filepath.Join(dest, "state.json"), rollback); err == nil {
		t.Fatal("rolled back a different state")
	}
	if _, err = os.Lstat(rollback); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("wrong rollback published: %v", err)
	}
	if got, err := os.ReadFile(filepath.Join(dest, name+".object-commit")); err != nil || !bytes.Equal(got, journal) {
		t.Fatalf("original pending changed: %v", err)
	}
}

func TestP04RestorePendingOnlyKeepsOriginalUnknown(t *testing.T) {
	root := t.TempDir()
	source, backup, dest := filepath.Join(root, "source"), filepath.Join(root, "backup"), filepath.Join(root, "dest")
	if err := os.Mkdir(source, 0700); err != nil {
		t.Fatal(err)
	}
	journal, err := json.Marshal(map[string]any{"version": 1, "state": "pending", "action": "state.initialize", "previous": strings.Repeat("0", 64), "integrity": strings.Repeat("a", 64)})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(source, "state.json.object-commit"), journal, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = CreateRecoveryBackup(source, backup, "PUBLIC", time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err = RestoreRecoveryBackup(backup, dest); err != nil {
		t.Fatal(err)
	}
	if s, err := New(Config{StatePath: filepath.Join(dest, "state.json")}); !errors.Is(err, errObjectCommitUnknown) {
		if s != nil {
			_ = s.Close()
		}
		t.Fatalf("pending-only state initialized: %v", err)
	}
	if got, err := os.ReadFile(filepath.Join(dest, "state.json.object-commit")); err != nil || !bytes.Equal(got, journal) {
		t.Fatalf("original journal changed: %v", err)
	}
	if _, err = os.Lstat(filepath.Join(dest, "state.json")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("created missing original: %v", err)
	}
	if observation, err := ObserveOriginalPendingCommit(filepath.Join(dest, "state.json")); err != nil || observation.Outcome != "NOT_APPLIED" {
		t.Fatalf("original observation: %#v %v", observation, err)
	}
}
