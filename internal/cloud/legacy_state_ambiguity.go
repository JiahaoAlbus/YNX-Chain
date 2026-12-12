package cloud

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"strings"
)

// This is a deny-only check, not proof that a legacy directory has one owner.
var ErrOriginalStateAmbiguous = errors.New("unmarked cloud directory has another possible original state or journal; inspect the originals before startup")

const legacyScanFileLimit int64 = 16 << 20
const legacyScanTotalLimit int64 = 64 << 20

func verifyLegacyStateAmbiguity(owner *cloudDataOwner, selected string) error {
	marker, err := owner.openOriginalRead(restoredStateSelectionFile)
	if err == nil {
		if err = marker.Close(); err != nil {
			return err
		}
		selectedFile, openErr := owner.openOriginalRead(selected)
		if errors.Is(openErr, os.ErrNotExist) {
			root, rootErr := openRecoveryRoot(owner)
			if rootErr != nil {
				return rootErr
			}
			_, telemetryErr := root.Lstat(ownedTelemetryDirFor(selected))
			closeErr := root.Close()
			if closeErr != nil {
				return closeErr
			}
			if telemetryErr == nil || !errors.Is(telemetryErr, os.ErrNotExist) {
				return errors.Join(ErrOriginalStateAmbiguous, telemetryErr)
			}
		} else if openErr != nil {
			return errors.Join(ErrOriginalStateAmbiguous, openErr)
		} else if err = selectedFile.Close(); err != nil {
			return err
		}
		return verifyRestoredStateSelection(owner, selected)
	}
	if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	selectedExists := false
	selectedFile, err := owner.openOriginalRead(selected)
	if err == nil {
		selectedExists = true
		if err = selectedFile.Close(); err != nil {
			return err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return errors.Join(ErrOriginalStateAmbiguous, err)
	}
	root, err := openRecoveryRoot(owner)
	if err != nil {
		return err
	}
	defer root.Close()
	dir, err := root.Open(".")
	if err != nil {
		return err
	}
	entries, readErr := dir.ReadDir(4097)
	closeErr := dir.Close()
	if readErr != nil && !errors.Is(readErr, io.EOF) {
		return readErr
	}
	if closeErr != nil {
		return closeErr
	}
	if len(entries) > 4096 {
		return ErrOriginalStateAmbiguous
	}
	for _, entry := range entries {
		name := entry.Name()
		if !selectedExists && name == ownedTelemetryDirFor(selected) {
			return ErrOriginalStateAmbiguous
		}
		if strings.HasSuffix(name, ".object-commit") && name != selected+".object-commit" {
			return ErrOriginalStateAmbiguous
		}
	}
	var total int64
	for _, entry := range entries {
		name := entry.Name()
		if name == selected || name == selected+".object-commit" || entry.IsDir() {
			continue
		}
		// If the requested snapshot is absent, an unclassified existing file
		// is enough to keep initialization UNKNOWN, even if it is damaged.
		if !selectedExists {
			return ErrOriginalStateAmbiguous
		}
		// State filenames are arbitrary, so inspect all other top-level files.
		// Inability to inspect one leaves the original identity unresolved.
		f, err := owner.openOriginalRead(name)
		if err != nil {
			return errors.Join(ErrOriginalStateAmbiguous, err)
		}
		info, statErr := f.Stat()
		if statErr != nil || info.Size() < 0 || info.Size() > legacyScanFileLimit || info.Size() > legacyScanTotalLimit-total {
			_ = f.Close()
			return errors.Join(ErrOriginalStateAmbiguous, statErr)
		}
		raw, readErr := io.ReadAll(io.LimitReader(f, legacyScanFileLimit+1))
		closeErr := f.Close()
		if readErr != nil || closeErr != nil || int64(len(raw)) > legacyScanFileLimit || int64(len(raw)) > legacyScanTotalLimit-total {
			return errors.Join(ErrOriginalStateAmbiguous, readErr, closeErr)
		}
		total += int64(len(raw))
		var state persistentState
		if json.Unmarshal(raw, &state) == nil && state.SchemaVersion > 0 && state.IntegrityHash != "" {
			return ErrOriginalStateAmbiguous
		}
		// A damaged state-shaped JSON is also UNKNOWN, not evidence that it
		// is safe to initialize or choose another state.
		if bytes.Contains(raw, []byte(`"schemaVersion"`)) && bytes.Contains(raw, []byte(`"integrityHash"`)) {
			return ErrOriginalStateAmbiguous
		}
	}
	return owner.verify()
}
