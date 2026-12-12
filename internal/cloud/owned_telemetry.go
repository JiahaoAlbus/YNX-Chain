package cloud

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

const ownedTelemetryDir = ".ynx-cloud-telemetry-v1"
const alternateOwnedTelemetryDir = ".ynx-cloud-telemetry-v1-alt"
const ownedTelemetryMarker = "source.json"
const ownedTelemetryFile = "telemetry.json"

func ownedTelemetryDirFor(stateName string) string {
	if stateName == ownedTelemetryDir {
		return alternateOwnedTelemetryDir
	}
	return ownedTelemetryDir
}

// A restored selection is not evidence of the origin of a legacy telemetry
// file. Do not silently abandon or overwrite it when changing defaults.
func refuseUnclassifiedLegacyTelemetry(owner *cloudDataOwner, selected string) error {
	if selected == ownedTelemetryFile {
		return nil
	}
	marker, err := owner.openOriginalRead(restoredStateSelectionFile)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if err = marker.Close(); err != nil {
		return err
	}
	f, err := owner.openOriginalRead(ownedTelemetryFile)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return errors.Join(ErrOriginalStateAmbiguous, err)
	}
	return errors.Join(ErrOriginalStateAmbiguous, f.Close())
}

// Without an explicit original selection, even damaged legacy telemetry may
// be the only remaining evidence. Do not create a fresh telemetry history or
// report persistence healthy merely because its contents cannot be parsed.
func checkLegacyTelemetryAbsent(owner *cloudDataOwner, selected string) error {
	if selected == ownedTelemetryFile {
		return nil
	}
	f, err := owner.openOriginalRead(ownedTelemetryFile)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return errors.Join(ErrOriginalStateAmbiguous, err)
	}
	return errors.Join(ErrOriginalStateAmbiguous, f.Close())
}

type telemetryOrigin struct {
	Version   int    `json:"version"`
	StateFile string `json:"stateFile"`
	Device    uint64 `json:"device"`
	Inode     uint64 `json:"inode"`
}

type telemetryRestoredBinding struct {
	Version      int    `json:"version"`
	StateFile    string `json:"stateFile"`
	Device       uint64 `json:"device"`
	Inode        uint64 `json:"inode"`
	OriginSHA256 string `json:"originSha256"`
}

func telemetryBindingName(device, inode uint64) string {
	return fmt.Sprintf("binding-%x-%x.json", device, inode)
}

func telemetryBinding(state string, device, inode uint64, origin []byte) ([]byte, error) {
	return json.Marshal(telemetryRestoredBinding{Version: 1, StateFile: state, Device: device, Inode: inode, OriginSHA256: fmt.Sprintf("%x", sha256.Sum256(origin))})
}

// Called only while publishing a verified recovery manifest and an exact
// selected snapshot. Keep the source record unchanged and add a binding for
// the staged destination inode, which survives its final directory rename.
func recordRestoredTelemetryBinding(root *os.Root, state string, device, inode uint64) error {
	namespace := ownedTelemetryDirFor(state)
	marker, err := readRecoveryRootFile(root, namespace+"/"+ownedTelemetryMarker, 4096)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var origin telemetryOrigin
	if json.Unmarshal(marker, &origin) != nil || origin.Version != 1 || origin.StateFile != state || origin.Device == 0 || origin.Inode == 0 {
		return nil
	}
	canonical, err := json.Marshal(origin)
	if err != nil || !bytes.Equal(canonical, marker) {
		return nil
	}
	body, err := telemetryBinding(state, device, inode, marker)
	if err != nil {
		return err
	}
	name := namespace + "/" + telemetryBindingName(device, inode)
	if err = writeRecoveryRootFile(root, name, body); errors.Is(err, os.ErrExist) {
		existing, readErr := readRecoveryRootFile(root, name, 4096)
		if readErr != nil || !bytes.Equal(existing, body) {
			return errors.Join(ErrOriginalStateAmbiguous, readErr)
		}
		return nil
	}
	return err
}

func verifyBackupTelemetrySource(owner *cloudDataOwner, root *os.Root) error {
	for _, namespace := range []string{ownedTelemetryDir, alternateOwnedTelemetryDir} {
		if err := verifyBackupTelemetryNamespace(owner, root, namespace); err != nil {
			return err
		}
	}
	return nil
}

func verifyBackupTelemetryNamespace(owner *cloudDataOwner, root *os.Root, namespace string) error {
	info, err := root.Lstat(namespace)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	// Either reserved name may be an arbitrary original state filename.
	if info.Mode().IsRegular() {
		return nil
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return ErrOriginalStateAmbiguous
	}
	marker, err := readRecoveryRootFile(root, namespace+"/"+ownedTelemetryMarker, 4096)
	if err != nil {
		return errors.Join(ErrOriginalStateAmbiguous, err)
	}
	var origin telemetryOrigin
	if json.Unmarshal(marker, &origin) != nil || origin.Version != 1 || origin.StateFile == "" || filepath.Base(origin.StateFile) != origin.StateFile || ownedTelemetryDirFor(origin.StateFile) != namespace {
		return ErrOriginalStateAmbiguous
	}
	state, err := owner.openOriginalRead(origin.StateFile)
	if err != nil {
		return errors.Join(ErrOriginalStateAmbiguous, err)
	}
	if err = state.Close(); err != nil {
		return err
	}
	s := &Service{stateOwner: owner, cfg: Config{StatePath: filepath.Join(owner.dir, origin.StateFile)}}
	dir, err := s.openOwnedTelemetry()
	if err != nil {
		return err
	}
	return dir.Close()
}

// Open only through the held original directory. The marker is created only
// with a new directory; an existing unmarked or mismatched directory is never
// claimed. A crash during initialisation therefore fails closed.
func (s *Service) openOwnedTelemetry() (*os.File, error) {
	o := s.stateOwner
	if o == nil {
		return nil, ErrInvalid
	}
	if err := o.verify(); err != nil {
		return nil, err
	}
	parent := int(o.data.Fd())
	namespace := ownedTelemetryDirFor(filepath.Base(s.cfg.StatePath))
	err := unix.Mkdirat(parent, namespace, 0700)
	created := err == nil
	if err != nil && !errors.Is(err, unix.EEXIST) {
		return nil, err
	}
	fd, err := unix.Openat(parent, namespace, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	dir := os.NewFile(uintptr(fd), "cloud-owned-telemetry")
	fail := func(e error) (*os.File, error) { _ = dir.Close(); return nil, e }
	if err = s.verifyOwnedTelemetryDir(dir); err != nil {
		return fail(err)
	}
	bound, ok := o.bound.Sys().(*syscall.Stat_t)
	if !ok {
		return fail(ErrInvalid)
	}
	stateName := filepath.Base(s.cfg.StatePath)
	want, err := json.Marshal(telemetryOrigin{Version: 1, StateFile: stateName, Device: uint64(bound.Dev), Inode: uint64(bound.Ino)})
	if err != nil {
		return fail(err)
	}
	if created {
		mfd, openErr := unix.Openat(fd, ownedTelemetryMarker, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0600)
		if openErr != nil {
			return fail(openErr)
		}
		m := os.NewFile(uintptr(mfd), "cloud-telemetry-origin")
		n, writeErr := m.Write(want)
		if writeErr == nil && n != len(want) {
			writeErr = io.ErrShortWrite
		}
		if writeErr == nil {
			writeErr = m.Sync()
		}
		closeErr := m.Close()
		if writeErr != nil || closeErr != nil {
			return fail(errors.Join(writeErr, closeErr))
		}
		if err = dir.Sync(); err != nil {
			return fail(err)
		}
		if err = o.data.Sync(); err != nil {
			return fail(err)
		}
	}
	body, err := readOwnedTelemetryFile(dir, ownedTelemetryMarker, 4096)
	if err != nil {
		return fail(errors.Join(ErrOriginalStateAmbiguous, err))
	}
	if !bytes.Equal(body, want) {
		var origin telemetryOrigin
		if json.Unmarshal(body, &origin) != nil || origin.Version != 1 || origin.StateFile != stateName || origin.Device == 0 || origin.Inode == 0 {
			return fail(ErrOriginalStateAmbiguous)
		}
		canonical, marshalErr := json.Marshal(origin)
		if marshalErr != nil || !bytes.Equal(canonical, body) {
			return fail(ErrOriginalStateAmbiguous)
		}
		expected, bindingErr := telemetryBinding(stateName, uint64(bound.Dev), uint64(bound.Ino), body)
		if bindingErr != nil {
			return fail(bindingErr)
		}
		actual, bindingErr := readOwnedTelemetryFile(dir, telemetryBindingName(uint64(bound.Dev), uint64(bound.Ino)), 4096)
		if bindingErr != nil || !bytes.Equal(actual, expected) {
			return fail(errors.Join(ErrOriginalStateAmbiguous, bindingErr))
		}
	}
	if err = s.verifyOwnedTelemetryDir(dir); err != nil {
		return fail(err)
	}
	return dir, nil
}

func (s *Service) verifyOwnedTelemetryDir(dir *os.File) error {
	if err := s.stateOwner.verify(); err != nil {
		return err
	}
	info, err := dir.Stat()
	if err != nil {
		return err
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	var named unix.Stat_t
	if !ok || !info.IsDir() || info.Mode().Perm() != 0700 || st.Uid != uint32(os.Getuid()) {
		return ErrInvalid
	}
	if err = unix.Fstatat(int(s.stateOwner.data.Fd()), ownedTelemetryDirFor(filepath.Base(s.cfg.StatePath)), &named, unix.AT_SYMLINK_NOFOLLOW); err != nil {
		return err
	}
	if named.Mode&unix.S_IFMT != unix.S_IFDIR || uint64(named.Dev) != uint64(st.Dev) || uint64(named.Ino) != uint64(st.Ino) {
		return ErrInvalid
	}
	return nil
}

func readOwnedTelemetryFile(dir *os.File, name string, limit int64) ([]byte, error) {
	fd, err := unix.Openat(int(dir.Fd()), name, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(fd), "cloud-owned-telemetry-file")
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !info.Mode().IsRegular() || st.Nlink != 1 || st.Uid != uint32(os.Getuid()) || info.Size() > limit {
		return nil, ErrInvalid
	}
	body, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || int64(len(body)) > limit {
		return nil, errors.Join(ErrInvalid, err)
	}
	return body, nil
}

func (s *Service) loadOwnedTelemetry(now time.Time) (telemetryState, error) {
	release, err := s.beginStateCall()
	if err != nil {
		return telemetryState{}, err
	}
	defer release()
	if err = checkLegacyTelemetryAbsent(s.stateOwner, filepath.Base(s.cfg.StatePath)); err != nil {
		return telemetryState{}, err
	}
	dir, err := s.openOwnedTelemetry()
	if err != nil {
		return telemetryState{}, err
	}
	defer dir.Close()
	body, err := readOwnedTelemetryFile(dir, ownedTelemetryFile, legacyScanFileLimit)
	if errors.Is(err, os.ErrNotExist) {
		return newTelemetryState(now), nil
	}
	if err != nil {
		return telemetryState{}, err
	}
	return decodeTelemetry(body)
}

func (s *Service) saveOwnedTelemetry(state *telemetryState) error {
	release, err := s.beginStateCall()
	if err != nil {
		return err
	}
	defer release()
	if err = checkLegacyTelemetryAbsent(s.stateOwner, filepath.Base(s.cfg.StatePath)); err != nil {
		return err
	}
	dir, err := s.openOwnedTelemetry()
	if err != nil {
		return err
	}
	defer dir.Close()
	// Never replace a pre-existing file that is not valid telemetry.
	old, err := readOwnedTelemetryFile(dir, ownedTelemetryFile, legacyScanFileLimit)
	if err == nil {
		if _, err = decodeTelemetry(old); err != nil {
			return err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	hash, err := telemetryIntegrity(*state)
	if err != nil {
		return err
	}
	state.IntegrityHash = hash
	body, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return err
	}
	name := ".tmp-" + newID("telemetry")
	fd, err := unix.Openat(int(dir.Fd()), name, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0600)
	if err != nil {
		return err
	}
	f := os.NewFile(uintptr(fd), "cloud-telemetry-write")
	n, writeErr := f.Write(body)
	if writeErr == nil && n != len(body) {
		writeErr = io.ErrShortWrite
	}
	if writeErr == nil {
		writeErr = f.Sync()
	}
	closeErr := f.Close()
	if writeErr != nil || closeErr != nil {
		return errors.Join(writeErr, closeErr)
	}
	if err = s.verifyOwnedTelemetryDir(dir); err != nil {
		return err
	}
	if err = unix.Renameat(int(dir.Fd()), name, int(dir.Fd()), ownedTelemetryFile); err != nil {
		return err
	}
	if err = dir.Sync(); err != nil {
		return err
	}
	return s.verifyOwnedTelemetryDir(dir)
}
