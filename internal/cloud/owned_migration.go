package cloud

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"

	"golang.org/x/sys/unix"
)

// A missing snapshot is not sufficient evidence of a fresh state: an existing
// journal, even a clear one, makes initialization fail closed. A new pending
// record is durable before the first snapshot can be published.
func (s *Service) initializeOwnedEmptyState() error {
	name, err := s.ownedStateName()
	if err != nil {
		return err
	}
	f, err := s.openCurrentIntent(false)
	if err == nil {
		closeErr := f.Close()
		return errors.Join(errObjectCommitUnknown, closeErr)
	}
	if !errors.Is(err, os.ErrNotExist) {
		return errors.Join(errObjectCommitUnknown, err)
	}
	integrity, err := stateIntegrity(s.state)
	if err != nil {
		return err
	}
	f, err = s.openCurrentIntent(true)
	if err != nil {
		return errors.Join(errObjectCommitUnknown, err)
	}
	err = writeObjectIntent(f, objectCommitIntent{Version: 1, State: "pending", Action: "state.initialize", Previous: strings.Repeat("0", 64), Integrity: integrity})
	if err == nil {
		err = s.verifyCurrentIntent(f)
	}
	closeErr := f.Close()
	if err != nil || closeErr != nil {
		return errors.Join(errObjectCommitUnknown, err, closeErr)
	}
	if err = s.syncCurrentDirectory(); err != nil {
		return errors.Join(errObjectCommitUnknown, err)
	}
	var after func() error
	if s.cfg.stateDirectorySync != nil {
		after = func() error { return s.cfg.stateDirectorySync(s.stateOwner.dir) }
	}
	if err = saveStateWithOwner(s.stateOwner, name, &s.state, after); err != nil {
		return errors.Join(errObjectCommitUnknown, err)
	}
	if err = s.clearObjectIntentLocked(); err != nil {
		return errors.Join(errObjectCommitUnknown, err)
	}
	return nil
}

// migrateOwnedState holds the original owner and journals the migration before
// replacing the snapshot. A pending journal is never cleared by a retry.
func (s *Service) migrateOwnedState(name string, state persistentState, original []byte) (persistentState, error) {
	journal, err := s.openCurrentIntent(false)
	if errors.Is(err, os.ErrNotExist) {
		journal, err = s.openCurrentIntent(true)
		if err == nil {
			err = writeObjectIntent(journal, objectCommitIntent{Version: 1, State: "clear"})
			if err == nil {
				err = s.verifyCurrentIntent(journal)
			}
			closeErr := journal.Close()
			if err != nil || closeErr != nil {
				return persistentState{}, errors.Join(errObjectCommitUnknown, err, closeErr)
			}
			if err = s.syncCurrentDirectory(); err != nil {
				return persistentState{}, errors.Join(errObjectCommitUnknown, err)
			}
			journal, err = s.openCurrentIntent(false)
		}
	}
	if err != nil {
		return persistentState{}, errors.Join(errObjectCommitUnknown, err)
	}
	intent, readErr := readObjectIntent(journal)
	closeErr := journal.Close()
	if readErr != nil || closeErr != nil || intent.State != "clear" {
		return persistentState{}, errors.Join(errObjectCommitUnknown, readErr, closeErr)
	}
	backup := fmt.Sprintf("%s.v%d.bak", name, state.SchemaVersion)
	if err = s.writeOwnedMigrationBackup(backup, original); err != nil {
		return persistentState{}, err
	}
	previous := state.IntegrityHash
	normalize(&state)
	migrateObjectProducts(&state)
	state.SchemaVersion = CurrentStateSchemaVersion
	if err = validateLifecycleState(state); err != nil {
		return persistentState{}, err
	}
	integrity, err := stateIntegrity(state)
	if err != nil {
		return persistentState{}, err
	}
	journal, err = s.openCurrentIntent(false)
	if err != nil {
		return persistentState{}, errors.Join(errObjectCommitUnknown, err)
	}
	intent, err = readObjectIntent(journal)
	if err == nil && intent.State != "clear" {
		err = errObjectCommitUnknown
	}
	if err == nil {
		err = writeObjectIntent(journal, objectCommitIntent{Version: 1, State: "pending", Action: "schema.migrate", Previous: previous, Integrity: integrity})
	}
	if err == nil {
		err = s.verifyCurrentIntent(journal)
	}
	closeErr = journal.Close()
	if err != nil || closeErr != nil {
		return persistentState{}, errors.Join(errObjectCommitUnknown, err, closeErr)
	}
	var after func() error
	if s.cfg.stateDirectorySync != nil {
		after = func() error { return s.cfg.stateDirectorySync(s.stateOwner.dir) }
	}
	if err = saveStateWithOwner(s.stateOwner, name, &state, after); err != nil {
		return persistentState{}, errors.Join(errObjectCommitUnknown, err)
	}
	if err = s.clearObjectIntentLocked(); err != nil {
		return persistentState{}, errors.Join(errObjectCommitUnknown, err)
	}
	return state, nil
}

func (s *Service) writeOwnedMigrationBackup(name string, original []byte) error {
	if err := s.stateOwner.verify(); err != nil {
		return err
	}
	fd, err := unix.Openat(int(s.stateOwner.data.Fd()), name, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0600)
	if errors.Is(err, unix.EEXIST) {
		f, openErr := s.stateOwner.openOriginalRead(name)
		if openErr != nil {
			return openErr
		}
		existing, readErr := io.ReadAll(f)
		closeErr := f.Close()
		if readErr != nil || closeErr != nil {
			return errors.Join(readErr, closeErr)
		}
		if !bytes.Equal(existing, original) {
			return errors.New("existing migration backup does not match migration source")
		}
		return s.syncCurrentDirectory()
	}
	if err != nil {
		return err
	}
	f := os.NewFile(uintptr(fd), "cloud-original-migration-backup")
	n, err := f.Write(original)
	if err == nil && n != len(original) {
		err = io.ErrShortWrite
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err != nil || closeErr != nil {
		return errors.Join(err, closeErr)
	}
	return s.syncCurrentDirectory()
}
