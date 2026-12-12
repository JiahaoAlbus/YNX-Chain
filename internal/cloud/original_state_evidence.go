package cloud

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// OriginalStateEvidence is a read-only description, not a migration proof,
// owner authorization, retry permission or exclusion of older writers.
type OriginalStateEvidence struct {
	StateFile         string `json:"stateFile"`
	StateSHA256       string `json:"stateSha256"`
	StateIntegrity    string `json:"stateIntegrity"`
	StateSchema       int    `json:"stateSchema"`
	BackupFile        string `json:"backupFile"`
	BackupSHA256      string `json:"backupSha256"`
	BackupIntegrity   string `json:"backupIntegrity"`
	BackupSchema      int    `json:"backupSchema"`
	ByteIdentical     bool   `json:"byteIdentical"`
	MigrationRelation string `json:"migrationRelation"`
	JournalState      string `json:"journalState"`
	SnapshotOutcome   string `json:"snapshotOutcome"`
	ObservationOnly   bool   `json:"observationOnly"`
	ReplayAuthorized  bool   `json:"replayAuthorized"`
}

func canonicalEvidenceDigest(value string) bool {
	if len(value) != 64 || value != strings.ToLower(value) {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil
}

// InspectOriginalStateEvidence compares caller-named files under a read-only
// participating owner. It never chooses an original, opens a writable sidecar,
// clears a journal or establishes that an old writer is isolated.
func InspectOriginalStateEvidence(statePath, backupName string) (OriginalStateEvidence, error) {
	if strings.TrimSpace(statePath) == "" || backupName == "" || backupName == "." || backupName == ".." || filepath.Base(backupName) != backupName || strings.ContainsAny(backupName, "/\\") {
		return OriginalStateEvidence{}, ErrInvalid
	}
	abs, err := filepath.Abs(statePath)
	if err != nil {
		return OriginalStateEvidence{}, err
	}
	abs = filepath.Clean(abs)
	name := filepath.Base(abs)
	if name == backupName || backupName == name+".object-commit" || backupName == restoredStateSelectionFile {
		return OriginalStateEvidence{}, ErrInvalid
	}
	owner, err := acquireReadOnlyCloudDataOwner(filepath.Dir(abs))
	if err != nil {
		return OriginalStateEvidence{}, err
	}
	defer owner.Close()
	if err = verifyRestoredStateSelection(owner, name); err != nil {
		return OriginalStateEvidence{}, err
	}
	readFile := func(file string, limit int64) ([]byte, error) {
		f, err := owner.openOriginalRead(file)
		if err != nil {
			return nil, err
		}
		raw, readErr := io.ReadAll(io.LimitReader(f, limit+1))
		closeErr := f.Close()
		if readErr != nil || closeErr != nil || int64(len(raw)) > limit {
			return nil, errors.Join(ErrInvalid, readErr, closeErr)
		}
		return raw, nil
	}
	type observation struct {
		state, backup, journal []byte
		missing                bool
	}
	read := func() (observation, error) {
		var result observation
		var err error
		result.state, err = readFile(name, legacyScanFileLimit)
		if err != nil {
			return result, err
		}
		result.backup, err = readFile(backupName, legacyScanFileLimit)
		if err != nil {
			return result, err
		}
		result.journal, err = readFile(name+".object-commit", 8192)
		if errors.Is(err, os.ErrNotExist) {
			result.missing = true
			return result, nil
		}
		return result, err
	}
	first, err := read()
	if err != nil {
		return OriginalStateEvidence{}, err
	}
	second, err := read()
	if err != nil || first.missing != second.missing || !bytes.Equal(first.state, second.state) || !bytes.Equal(first.backup, second.backup) || !bytes.Equal(first.journal, second.journal) {
		return OriginalStateEvidence{}, errors.Join(errObjectCommitUnknown, err)
	}
	if err = owner.verify(); err != nil {
		return OriginalStateEvidence{}, errors.Join(errObjectCommitUnknown, err)
	}
	var state, backup persistentState
	if json.Unmarshal(first.state, &state) != nil || json.Unmarshal(first.backup, &backup) != nil || state.SchemaVersion < 1 || state.SchemaVersion > CurrentStateSchemaVersion || backup.SchemaVersion < 1 || backup.SchemaVersion > CurrentStateSchemaVersion || state.IntegrityHash == "" || backup.IntegrityHash == "" || !verifyStoredState(first.state, state) || !verifyStoredState(first.backup, backup) {
		return OriginalStateEvidence{}, ErrInvalid
	}
	result := OriginalStateEvidence{StateFile: name, StateSHA256: hashBytes(first.state), StateIntegrity: state.IntegrityHash, StateSchema: state.SchemaVersion, BackupFile: backupName, BackupSHA256: hashBytes(first.backup), BackupIntegrity: backup.IntegrityHash, BackupSchema: backup.SchemaVersion, ByteIdentical: bytes.Equal(first.state, first.backup), MigrationRelation: "NOT_PROVEN", JournalState: "MISSING", SnapshotOutcome: "UNKNOWN", ObservationOnly: true}
	if first.missing {
		return result, nil
	}
	var intent objectCommitIntent
	if json.Unmarshal(first.journal, &intent) != nil || intent.Version != 1 || (intent.State != "clear" && intent.State != "pending") {
		result.JournalState = "INVALID"
		return result, nil
	}
	if intent.State == "clear" {
		result.JournalState = "CLEAR"
		return result, nil
	}
	result.JournalState = "PENDING"
	if !canonicalEvidenceDigest(intent.Integrity) || !canonicalEvidenceDigest(intent.Previous) || intent.Action == "" {
		result.JournalState = "INVALID"
		return result, nil
	}
	if state.IntegrityHash == intent.Previous && state.IntegrityHash != intent.Integrity {
		result.SnapshotOutcome = "NOT_APPLIED"
	}
	if state.IntegrityHash == intent.Integrity && state.IntegrityHash != intent.Previous {
		result.SnapshotOutcome = "COMMITTED"
	}
	return result, nil
}
