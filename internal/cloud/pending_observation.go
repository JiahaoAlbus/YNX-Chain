package cloud

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
)

// ObserveOriginalPendingCommit reads the original journal and snapshot twice
// under the cooperating owner lock. It never clears a journal or retries an
// operation. NOT_APPLIED is a snapshot observation, not an authorization to
// replay, and old nonparticipating writers must be externally isolated.
func ObserveOriginalPendingCommit(statePath string) (ObjectCommitObservation, error) {
	abs, err := filepath.Abs(statePath)
	if err != nil || strings.TrimSpace(statePath) == "" {
		return ObjectCommitObservation{}, errors.Join(ErrInvalid, err)
	}
	abs = filepath.Clean(abs)
	owner, err := acquireReadOnlyCloudDataOwner(filepath.Dir(abs))
	if err != nil {
		return ObjectCommitObservation{}, err
	}
	defer owner.Close()
	if err = owner.verify(); err != nil {
		return ObjectCommitObservation{}, err
	}
	name := filepath.Base(abs)
	if err = verifyRestoredStateSelection(owner, name); err != nil {
		return ObjectCommitObservation{}, err
	}
	read := func() (objectCommitIntent, []byte, string, error) {
		f, err := owner.openOriginalRead(name + ".object-commit")
		if err != nil {
			return objectCommitIntent{}, nil, "", err
		}
		intent, readErr := readObjectIntent(f)
		closeErr := f.Close()
		if readErr != nil || closeErr != nil || intent.State != "pending" || !canonicalEvidenceDigest(intent.Previous) || !canonicalEvidenceDigest(intent.Integrity) {
			return objectCommitIntent{}, nil, "", errors.Join(errObjectCommitUnknown, readErr, closeErr)
		}
		f, err = owner.openOriginalRead(name)
		if errors.Is(err, os.ErrNotExist) && intent.Action == "state.initialize" && intent.Previous == strings.Repeat("0", 64) {
			return intent, nil, intent.Previous, nil
		}
		if err != nil {
			return objectCommitIntent{}, nil, "", err
		}
		body, readErr := io.ReadAll(f)
		closeErr = f.Close()
		if readErr != nil || closeErr != nil {
			return objectCommitIntent{}, nil, "", errors.Join(readErr, closeErr)
		}
		var state persistentState
		if json.Unmarshal(body, &state) != nil || state.SchemaVersion < 1 || state.SchemaVersion > CurrentStateSchemaVersion || state.IntegrityHash == "" || !verifyStoredState(body, state) {
			return objectCommitIntent{}, nil, "", errObjectCommitUnknown
		}
		return intent, body, state.IntegrityHash, nil
	}
	first, body, hash, err := read()
	if err != nil {
		return ObjectCommitObservation{}, errors.Join(errObjectCommitUnknown, err)
	}
	second, body2, hash2, err := read()
	if err != nil || first != second || hash != hash2 || !bytes.Equal(body, body2) {
		return ObjectCommitObservation{}, errors.Join(errObjectCommitUnknown, err)
	}
	if err = owner.verify(); err != nil {
		return ObjectCommitObservation{}, errors.Join(errObjectCommitUnknown, err)
	}
	if hash == first.Previous && hash != first.Integrity {
		return ObjectCommitObservation{Action: first.Action, ObjectID: first.ObjectID, Integrity: hash, Outcome: "NOT_APPLIED"}, nil
	}
	if hash == first.Integrity && hash != first.Previous {
		return ObjectCommitObservation{Action: first.Action, ObjectID: first.ObjectID, Integrity: hash, Outcome: "COMMITTED"}, nil
	}
	return ObjectCommitObservation{}, errObjectCommitUnknown
}
