package cloud

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"syscall"

	"golang.org/x/sys/unix"
)

const restoredStateSelectionFile = ".ynx-cloud-restored-state-selection"

type restoredStateSelection struct {
	Version   int    `json:"version"`
	StateFile string `json:"stateFile"`
}

// The local record prevents an accidental switch to a different state after
// restore. It is not evidence that nonparticipating old writers are fenced.
func verifyRestoredStateSelection(owner *cloudDataOwner, name string) error {
	f, err := owner.openOriginalRead(restoredStateSelectionFile)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	raw, readErr := io.ReadAll(io.LimitReader(f, 4097))
	closeErr := f.Close()
	if readErr != nil || closeErr != nil {
		return errors.Join(readErr, closeErr)
	}
	var selected restoredStateSelection
	if len(raw) > 4096 || json.Unmarshal(raw, &selected) != nil || selected.Version != 1 || selected.StateFile != name {
		return errors.New("restored original state filename does not match selected state")
	}
	return owner.verify()
}

// These methods operate relative to the participating original owner. They do
// not fence older writers that ignore the owner lock.
func (s *Service) ownedStateName() (string, error) {
	if s.stateOwner == nil {
		return "", ErrInvalid
	}
	if err := s.stateOwner.verify(); err != nil {
		return "", err
	}
	abs, err := filepath.Abs(s.cfg.StatePath)
	if err != nil {
		return "", err
	}
	parent, err := filepath.EvalSymlinks(filepath.Dir(abs))
	if err != nil || parent != s.stateOwner.dir {
		return "", errors.Join(ErrInvalid, err)
	}
	return filepath.Base(abs), nil
}

func (s *Service) openCurrentIntent(create bool) (*os.File, error) {
	if s.stateOwner == nil {
		return openObjectIntent(s.objectIntentPath(), create)
	}
	name, err := s.ownedStateName()
	if err != nil {
		return nil, err
	}
	name += ".object-commit"
	flags := unix.O_RDWR | unix.O_NOFOLLOW | unix.O_NONBLOCK | unix.O_CLOEXEC
	if create {
		flags |= unix.O_CREAT | unix.O_EXCL
	}
	fd, err := unix.Openat(int(s.stateOwner.data.Fd()), name, flags, 0600)
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(fd), "cloud-original-intent")
	if err = s.verifyCurrentIntent(f); err != nil {
		_ = f.Close()
		return nil, err
	}
	return f, nil
}

func (s *Service) verifyCurrentIntent(f *os.File) error {
	if s.stateOwner == nil {
		return checkCloudIntentFile(f, s.objectIntentPath())
	}
	name, err := s.ownedStateName()
	if err != nil {
		return err
	}
	info, err := f.Stat()
	if err != nil {
		return err
	}
	held, ok := info.Sys().(*syscall.Stat_t)
	var named unix.Stat_t
	if !ok || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || held.Nlink != 1 || held.Uid != uint32(os.Getuid()) {
		return ErrInvalid
	}
	if err = unix.Fstatat(int(s.stateOwner.data.Fd()), name+".object-commit", &named, unix.AT_SYMLINK_NOFOLLOW); err != nil {
		return err
	}
	if uint64(named.Dev) != uint64(held.Dev) || uint64(named.Ino) != uint64(held.Ino) || named.Nlink != 1 || named.Mode&unix.S_IFMT != unix.S_IFREG {
		return ErrInvalid
	}
	return nil
}

func checkCloudIntentFile(f *os.File, name string) error {
	held, err := f.Stat()
	if err != nil {
		return err
	}
	named, err := os.Lstat(name)
	if err != nil || !os.SameFile(held, named) {
		return errors.Join(ErrInvalid, err)
	}
	return nil
}

func (s *Service) loadCurrentState() (persistentState, error) {
	if s.stateOwner == nil {
		return loadState(s.cfg.StatePath)
	}
	name, err := s.ownedStateName()
	if err != nil {
		return persistentState{}, err
	}
	f, err := s.stateOwner.openOriginalRead(name)
	if err != nil {
		return persistentState{}, err
	}
	b, readErr := io.ReadAll(f)
	closeErr := f.Close()
	if readErr != nil || closeErr != nil {
		return persistentState{}, errors.Join(readErr, closeErr)
	}
	if err = s.stateOwner.verify(); err != nil {
		return persistentState{}, err
	}
	var state persistentState
	if json.Unmarshal(b, &state) != nil || state.SchemaVersion < 1 || state.SchemaVersion > CurrentStateSchemaVersion || state.IntegrityHash == "" || !verifyStoredState(b, state) {
		return persistentState{}, ErrInvalid
	}
	if state.SchemaVersion < CurrentStateSchemaVersion {
		if s.cfg.RequireExistingState {
			return persistentState{}, errors.New("selected original state requires explicit schema migration")
		}
		return s.migrateOwnedState(name, state, b)
	}
	normalize(&state)
	if err := validateLifecycleState(state); err != nil {
		return persistentState{}, fmt.Errorf("validate storage lifecycle state: %w", err)
	}
	return state, nil
}

func (s *Service) syncCurrentDirectory() error {
	if s.stateOwner != nil {
		if err := s.stateOwner.verify(); err != nil {
			return err
		}
		if err := s.stateOwner.data.Sync(); err != nil {
			return err
		}
		if s.cfg.stateDirectorySync != nil {
			if err := s.cfg.stateDirectorySync(filepath.Dir(s.cfg.StatePath)); err != nil {
				return err
			}
		}
		return s.stateOwner.verify()
	}
	if s.cfg.stateDirectorySync != nil {
		return s.cfg.stateDirectorySync(filepath.Dir(s.cfg.StatePath))
	}
	return syncObjectDirectory(filepath.Dir(s.cfg.StatePath))
}
