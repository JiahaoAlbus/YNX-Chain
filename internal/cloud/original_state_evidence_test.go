package cloud

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestP04OriginalStateEvidenceReadOnlyMigration(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	statePath := filepath.Join(dir, "state.json")
	if err := writeLegacyState(statePath, 2, newState()); err != nil {
		t.Fatal(err)
	}
	s, err := New(Config{StatePath: statePath})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	backupName := "state.json.v2.bak"
	backupPath := filepath.Join(dir, backupName)
	state, err := os.ReadFile(statePath)
	if err != nil {
		t.Fatal(err)
	}
	backup, err := os.ReadFile(backupPath)
	if err != nil {
		t.Fatal(err)
	}
	var current persistentState
	if err = json.Unmarshal(state, &current); err != nil {
		t.Fatal(err)
	}
	journal, err := json.Marshal(objectCommitIntent{Version: 1, State: "pending", Action: "PUBLIC.original", Previous: current.IntegrityHash, Integrity: strings.Repeat("a", 64)})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(statePath+".object-commit", journal, 0600); err != nil {
		t.Fatal(err)
	}
	if s, err = New(Config{StatePath: statePath}); !errors.Is(err, ErrOriginalStateAmbiguous) {
		if s != nil {
			_ = s.Close()
		}
		t.Fatalf("migration backup not rejected: %v", err)
	}
	evidence, err := InspectOriginalStateEvidence(statePath, backupName)
	if err != nil {
		t.Fatal(err)
	}
	if evidence.StateSHA256 != hashBytes(state) || evidence.BackupSHA256 != hashBytes(backup) || evidence.StateSchema != CurrentStateSchemaVersion || evidence.BackupSchema != 2 || evidence.ByteIdentical || evidence.MigrationRelation != "NOT_PROVEN" || evidence.JournalState != "PENDING" || evidence.SnapshotOutcome != "NOT_APPLIED" || !evidence.ObservationOnly || evidence.ReplayAuthorized {
		t.Fatalf("unexpected evidence: %#v", evidence)
	}
	if observation, err := ObserveOriginalPendingCommit(statePath); err != nil || observation.Action != "PUBLIC.original" || observation.Outcome != "NOT_APPLIED" {
		t.Fatalf("original observation: %#v %v", observation, err)
	}
	for path, want := range map[string][]byte{statePath: state, backupPath: backup, statePath + ".object-commit": journal} {
		if got, err := os.ReadFile(path); err != nil || !bytes.Equal(got, want) {
			t.Fatalf("original changed: %s: %v", path, err)
		}
	}
	for _, invalid := range []string{"", "../other", "state.json", "state.json.object-commit"} {
		if _, err = InspectOriginalStateEvidence(statePath, invalid); err == nil {
			t.Fatalf("accepted %q", invalid)
		}
	}
	if err = os.Symlink(backupName, filepath.Join(dir, "alias")); err != nil {
		t.Fatal(err)
	}
	if _, err = InspectOriginalStateEvidence(statePath, "alias"); err == nil {
		t.Fatal("accepted symlink")
	}
	// A fresh copy has no writable owner sidecar. Inspection must not create
	// one, and a missing journal must remain UNKNOWN.
	copyDir := filepath.Join(filepath.Dir(dir), "read-only-copy")
	if err = os.Mkdir(copyDir, 0700); err != nil {
		t.Fatal(err)
	}
	copyState := filepath.Join(copyDir, "state.json")
	if err = os.WriteFile(copyState, state, 0600); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(copyDir, backupName), backup, 0600); err != nil {
		t.Fatal(err)
	}
	copyEvidence, err := InspectOriginalStateEvidence(copyState, backupName)
	if err != nil || copyEvidence.JournalState != "MISSING" || copyEvidence.SnapshotOutcome != "UNKNOWN" || copyEvidence.ReplayAuthorized {
		t.Fatalf("missing journal: %#v %v", copyEvidence, err)
	}
	if _, err = os.Lstat(filepath.Join(filepath.Dir(copyDir), ".read-only-copy.ynx-cloud-owner.writer.lock")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("inspection created writable sidecar: %v", err)
	}
	invalidJournal, err := json.Marshal(objectCommitIntent{Version: 1, State: "pending", Action: "PUBLIC.invalid", Previous: current.IntegrityHash, Integrity: strings.Repeat("z", 64)})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(copyState+".object-commit", invalidJournal, 0600); err != nil {
		t.Fatal(err)
	}
	invalidEvidence, err := InspectOriginalStateEvidence(copyState, backupName)
	if err != nil || invalidEvidence.JournalState != "INVALID" || invalidEvidence.SnapshotOutcome != "UNKNOWN" || invalidEvidence.ReplayAuthorized {
		t.Fatalf("invalid journal: %#v %v", invalidEvidence, err)
	}
	if _, err = ObserveOriginalPendingCommit(copyState); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("invalid original observation: %v", err)
	}
	if got, err := os.ReadFile(copyState + ".object-commit"); err != nil || !bytes.Equal(got, invalidJournal) {
		t.Fatalf("invalid journal changed: %v", err)
	}
	owner, err := acquireCloudDataOwner(copyDir)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = InspectOriginalStateEvidence(copyState, backupName); !errors.Is(err, errCloudStateWriterBusy) {
		_ = owner.Close()
		t.Fatalf("inspection bypassed held owner: %v", err)
	}
	if err = owner.Close(); err != nil {
		t.Fatal(err)
	}
}
