package cloud

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"

	"golang.org/x/sys/unix"
)

// Accept the briefly emitted extension when reading existing backups, but do
// not emit it in v1 or trust it to authorize a restored object root.
type recoveryManifestInput struct {
	RecoveryManifest
	ObjectRootDigest string `json:"objectRootDigest,omitempty"`
}

func validRecoveryRootDigest(value string) bool {
	if value == "" {
		return true
	}
	if len(value) != 64 || value != strings.ToLower(value) {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil
}

func recoveryOwner(owners []*cloudDataOwner, raw string) (*cloudDataOwner, error) {
	abs, err := filepath.Abs(raw)
	if err != nil {
		return nil, err
	}
	parent, err := filepath.EvalSymlinks(filepath.Dir(filepath.Clean(abs)))
	if err != nil {
		return nil, err
	}
	dir := filepath.Join(parent, filepath.Base(abs))
	for _, owner := range owners {
		if owner.dir == dir {
			return owner, nil
		}
	}
	return nil, ErrInvalid
}

func canonicalRecoveryPath(raw string) (string, error) {
	if strings.TrimSpace(raw) == "" {
		return "", ErrInvalid
	}
	abs, err := filepath.Abs(raw)
	if err != nil {
		return "", err
	}
	abs = filepath.Clean(abs)
	parent, err := filepath.EvalSymlinks(filepath.Dir(abs))
	if err != nil {
		return "", err
	}
	return filepath.Join(parent, filepath.Base(abs)), nil
}

func closeRecoveryOwners(owners []*cloudDataOwner) {
	for i := len(owners) - 1; i >= 0; i-- {
		_ = owners[i].Close()
	}
}

func openRecoveryRoot(owner *cloudDataOwner) (*os.Root, error) {
	if err := owner.verify(); err != nil {
		return nil, err
	}
	root, err := os.OpenRoot(owner.dir)
	if err != nil {
		return nil, err
	}
	info, err := root.Stat(".")
	if err != nil || !os.SameFile(info, owner.bound) {
		_ = root.Close()
		return nil, errors.Join(ErrInvalid, err)
	}
	if err = owner.verify(); err != nil {
		_ = root.Close()
		return nil, err
	}
	return root, nil
}

func createRecoveryDirectory(owner *cloudDataOwner) error {
	if owner.bound != nil {
		return errors.New("recovery destination must not already exist")
	}
	if err := owner.verifyAnchor(); err != nil {
		return err
	}
	if err := owner.lock.verify(); err != nil {
		return err
	}
	if err := unix.Mkdirat(int(owner.anchor.Fd()), filepath.Base(owner.dir), 0700); err != nil {
		return err
	}
	return owner.bind()
}

func writeRecoveryRootFile(root *os.Root, name string, body []byte) error {
	if err := root.MkdirAll(path.Dir(name), 0700); err != nil {
		return err
	}
	f, err := root.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return err
	}
	n, err := f.Write(body)
	if err == nil && n != len(body) {
		err = io.ErrShortWrite
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	return errors.Join(err, closeErr)
}

// CreateRecoveryBackup obtains the same directory owners as Service. The
// roots are checked against the held inodes before any copy and stay pinned.
func syncRecoveryDirectories(root *os.Root) error {
	dirs := []string{}
	if err := fs.WalkDir(root.FS(), ".", func(name string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.Type()&os.ModeSymlink != 0 {
			return ErrInvalid
		}
		if entry.IsDir() {
			dirs = append(dirs, name)
		}
		return nil
	}); err != nil {
		return err
	}
	sort.Slice(dirs, func(i, j int) bool { return len(dirs[i]) > len(dirs[j]) })
	for _, name := range dirs {
		f, err := root.Open(name)
		if err != nil {
			return err
		}
		err = f.Sync()
		closeErr := f.Close()
		if err != nil || closeErr != nil {
			return errors.Join(err, closeErr)
		}
	}
	return nil
}

func CreateRecoveryBackup(source, destination, boundary string, now time.Time) (RecoveryManifest, error) {
	srcPath, err := canonicalRecoveryPath(source)
	if err != nil {
		return RecoveryManifest{}, err
	}
	dstPath, err := canonicalRecoveryPath(destination)
	if err != nil {
		return RecoveryManifest{}, err
	}
	if srcPath == dstPath || strings.HasPrefix(dstPath+string(filepath.Separator), srcPath+string(filepath.Separator)) {
		return RecoveryManifest{}, errors.New("backup destination must be outside the live data directory")
	}
	owners, err := acquireCloudDataOwnerSet(source, destination)
	if err != nil {
		return RecoveryManifest{}, err
	}
	defer closeRecoveryOwners(owners)
	src, err := recoveryOwner(owners, source)
	if err != nil {
		return RecoveryManifest{}, err
	}
	dst, err := recoveryOwner(owners, destination)
	if err != nil {
		return RecoveryManifest{}, err
	}
	if src == dst || strings.HasPrefix(dst.dir+string(filepath.Separator), src.dir+string(filepath.Separator)) {
		return RecoveryManifest{}, errors.New("backup destination must be outside the live data directory")
	}
	srcRoot, err := openRecoveryRoot(src)
	if err != nil {
		return RecoveryManifest{}, err
	}
	defer srcRoot.Close()
	if err = verifyBackupTelemetrySource(src, srcRoot); err != nil {
		return RecoveryManifest{}, err
	}
	if err = createRecoveryDirectory(dst); err != nil {
		return RecoveryManifest{}, err
	}
	dstRoot, err := openRecoveryRoot(dst)
	if err != nil {
		return RecoveryManifest{}, err
	}
	defer dstRoot.Close()
	manifest := RecoveryManifest{Schema: "ynx-cloud-recovery/v1", CreatedAt: now.UTC().Format(time.RFC3339), StorageBoundary: boundary, Files: []RecoveryFile{}}
	var total int64
	err = fs.WalkDir(srcRoot.FS(), ".", func(name string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if name == "." {
			return nil
		}
		if entry.Type()&os.ModeSymlink != 0 {
			return fmt.Errorf("backup rejects symlink %s", name)
		}
		if entry.IsDir() {
			return dstRoot.MkdirAll(name, 0700)
		}
		f, err := srcRoot.OpenFile(name, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
		if err != nil {
			return err
		}
		info, statErr := f.Stat()
		if statErr != nil || !info.Mode().IsRegular() {
			_ = f.Close()
			return errors.Join(errors.New("backup rejects non-regular file"), statErr)
		}
		body, readErr := io.ReadAll(io.LimitReader(f, maxRecoveryBytes-total+1))
		closeErr := f.Close()
		if readErr != nil || closeErr != nil {
			return errors.Join(readErr, closeErr)
		}
		total += int64(len(body))
		if total > maxRecoveryBytes {
			return errors.New("backup exceeds recovery size policy")
		}
		if err = writeRecoveryRootFile(dstRoot, name, body); err != nil {
			return err
		}
		manifest.Files = append(manifest.Files, RecoveryFile{Path: name, Bytes: int64(len(body)), SHA256: hashBytes(body)})
		return nil
	})
	if err != nil {
		return RecoveryManifest{}, err
	}
	sort.Slice(manifest.Files, func(i, j int) bool { return manifest.Files[i].Path < manifest.Files[j].Path })
	body, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return RecoveryManifest{}, err
	}
	if err = writeRecoveryRootFile(dstRoot, "recovery-manifest.json", append(body, '\n')); err != nil {
		return RecoveryManifest{}, err
	}
	if err = syncRecoveryDirectories(dstRoot); err != nil {
		return RecoveryManifest{}, err
	}
	if err = dst.anchor.Sync(); err != nil {
		return RecoveryManifest{}, err
	}
	if err = src.verify(); err != nil {
		return RecoveryManifest{}, err
	}
	if err = dst.verify(); err != nil {
		return RecoveryManifest{}, err
	}
	return manifest, nil
}

func readRecoveryRootFile(root *os.Root, name string, limit int64) ([]byte, error) {
	if !fs.ValidPath(name) || name == "." {
		return nil, ErrInvalid
	}
	parts := strings.Split(name, "/")
	for i := range parts {
		prefix := strings.Join(parts[:i+1], "/")
		info, err := root.Lstat(prefix)
		if err != nil {
			return nil, err
		}
		if info.Mode()&os.ModeSymlink != 0 || (i < len(parts)-1 && !info.IsDir()) {
			return nil, ErrInvalid
		}
	}
	f, err := root.OpenFile(name, os.O_RDONLY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return nil, err
	}
	info, statErr := f.Stat()
	if statErr != nil || !info.Mode().IsRegular() {
		_ = f.Close()
		return nil, errors.Join(ErrInvalid, statErr)
	}
	body, readErr := io.ReadAll(io.LimitReader(f, limit+1))
	closeErr := f.Close()
	if readErr != nil || closeErr != nil {
		return nil, errors.Join(readErr, closeErr)
	}
	if int64(len(body)) > limit {
		return nil, ErrInvalid
	}
	return body, nil
}

func verifyRecoveryRoot(root *os.Root) (RecoveryManifest, error) {
	raw, err := readRecoveryRootFile(root, "recovery-manifest.json", 4<<20)
	if err != nil {
		return RecoveryManifest{}, err
	}
	decoder := json.NewDecoder(strings.NewReader(string(raw)))
	decoder.DisallowUnknownFields()
	var wire recoveryManifestInput
	if err = decoder.Decode(&wire); err != nil || decoder.Decode(&struct{}{}) != io.EOF || wire.Schema != "ynx-cloud-recovery/v1" || wire.CreatedAt == "" || wire.StorageBoundary == "" || len(wire.Files) == 0 || !validRecoveryRootDigest(wire.ObjectRootDigest) {
		return RecoveryManifest{}, errors.New("invalid recovery manifest")
	}
	manifest := wire.RecoveryManifest
	seen := map[string]bool{}
	var total int64
	for _, file := range manifest.Files {
		if !fs.ValidPath(file.Path) || file.Path == "." || seen[file.Path] || file.Bytes < 0 || len(file.SHA256) != 64 || file.Bytes > maxRecoveryBytes-total {
			return RecoveryManifest{}, errors.New("unsafe recovery manifest entry")
		}
		seen[file.Path] = true
		total += file.Bytes
		body, err := readRecoveryRootFile(root, file.Path, file.Bytes)
		if err != nil || int64(len(body)) != file.Bytes || hashBytes(body) != file.SHA256 {
			return RecoveryManifest{}, fmt.Errorf("recovery integrity mismatch for %s", file.Path)
		}
	}
	return manifest, nil
}

// recoveryRecordedRoots derives only roots explicitly referenced by the
// verified original snapshot whose exact content-addressed blob is present in
// the verified backup. It does not select or retry any original operation.
func recoveryRecordedRoots(root *os.Root, manifest RecoveryManifest, stateName string) (map[string]bool, error) {
	roots := map[string]bool{}
	files := make(map[string]string, len(manifest.Files))
	for _, file := range manifest.Files {
		files[file.Path] = file.SHA256
	}
	stateHash, ok := files[stateName]
	if !ok {
		return nil, errors.New("original state file not present in recovery manifest")
	}
	raw, err := readRecoveryRootFile(root, stateName, maxRecoveryBytes)
	if err != nil || hashBytes(raw) != stateHash {
		return nil, errors.New("original recovery state does not match manifest")
	}
	var state persistentState
	if json.Unmarshal(raw, &state) != nil || state.IntegrityHash == "" || !verifyStoredState(raw, state) {
		return nil, errors.New("original recovery state integrity invalid")
	}
	add := func(ref, hash string) {
		local := ownedLocalObjectStore{}
		rel, err := local.relativeRef(ref, hash)
		if err != nil || files["objects/"+rel] != hash {
			return
		}
		clean := filepath.Clean(ref)
		suffix := string(filepath.Separator) + filepath.FromSlash(rel)
		if !strings.HasSuffix(clean, suffix) {
			return
		}
		originalRoot := filepath.Clean(strings.TrimSuffix(clean, suffix))
		if filepath.Base(originalRoot) != "objects" {
			return
		}
		roots[hashBytes([]byte(originalRoot))] = true
	}
	for _, versions := range state.Versions {
		for _, version := range versions {
			add(version.BlobPath, version.Hash)
		}
	}
	for _, upload := range state.MultipartUploads {
		for _, part := range upload.Parts {
			add(part.Ref, part.Hash)
		}
	}
	for _, deletion := range state.BlobDeletions {
		add(deletion.Ref, deletion.Hash)
	}
	for _, upload := range state.DirectUploads {
		add(upload.ProviderRef, upload.ExpectedHash)
	}
	return roots, nil
}

// RestoreRecoveryBackup keeps both the backup and destination owners for the
// whole copy. Its final directory publication is exclusive and fd-relative.
func RestoreRecoveryBackup(source, destination string) (RecoveryManifest, error) {
	return restoreRecoveryBackup(source, destination, "state.json", false)
}

// RestoreRecoveryBackupWithStateFile binds restored objects to the exact
// original state filename supplied by the caller. It does not infer a state
// file from similarly named entries in a backup.
func RestoreRecoveryBackupWithStateFile(source, destination, stateName string) (RecoveryManifest, error) {
	if stateName == "" || stateName == "." || stateName == ".." || filepath.Base(stateName) != stateName || !fs.ValidPath(stateName) || stateName == "recovery-manifest.json" {
		return RecoveryManifest{}, ErrInvalid
	}
	return restoreRecoveryBackup(source, destination, stateName, true)
}

func restoreRecoveryBackup(source, destination, stateName string, requireState bool) (RecoveryManifest, error) {
	srcPath, err := canonicalRecoveryPath(source)
	if err != nil {
		return RecoveryManifest{}, err
	}
	dstPath, err := canonicalRecoveryPath(destination)
	if err != nil {
		return RecoveryManifest{}, err
	}
	if srcPath == dstPath || strings.HasPrefix(dstPath+string(filepath.Separator), srcPath+string(filepath.Separator)) {
		return RecoveryManifest{}, ErrInvalid
	}
	owners, err := acquireCloudDataOwnerSet(source, destination)
	if err != nil {
		return RecoveryManifest{}, err
	}
	defer closeRecoveryOwners(owners)
	src, err := recoveryOwner(owners, source)
	if err != nil {
		return RecoveryManifest{}, err
	}
	dst, err := recoveryOwner(owners, destination)
	if err != nil {
		return RecoveryManifest{}, err
	}
	if dst.bound != nil {
		return RecoveryManifest{}, errors.New("restore destination must not already exist")
	}
	srcRoot, err := openRecoveryRoot(src)
	if err != nil {
		return RecoveryManifest{}, err
	}
	defer srcRoot.Close()
	manifest, err := verifyRecoveryRoot(srcRoot)
	if err != nil {
		return RecoveryManifest{}, err
	}
	temp := "." + filepath.Base(dst.dir) + ".restore-" + newID("tmp")
	if err = dst.verifyAnchor(); err != nil {
		return RecoveryManifest{}, err
	}
	if err = dst.lock.verify(); err != nil {
		return RecoveryManifest{}, err
	}
	if err = unix.Mkdirat(int(dst.anchor.Fd()), temp, 0700); err != nil {
		return RecoveryManifest{}, err
	}
	var tempStat unix.Stat_t
	if err = unix.Fstatat(int(dst.anchor.Fd()), temp, &tempStat, unix.AT_SYMLINK_NOFOLLOW); err != nil {
		return RecoveryManifest{}, err
	}
	tempRoot, err := os.OpenRoot(filepath.Join(filepath.Dir(dst.dir), temp))
	if err != nil {
		return RecoveryManifest{}, err
	}
	defer tempRoot.Close()
	info, err := tempRoot.Stat(".")
	if err != nil {
		return RecoveryManifest{}, err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !info.IsDir() || uint64(stat.Dev) != uint64(tempStat.Dev) || uint64(stat.Ino) != uint64(tempStat.Ino) {
		return RecoveryManifest{}, ErrInvalid
	}
	for _, file := range manifest.Files {
		body, err := readRecoveryRootFile(srcRoot, file.Path, file.Bytes)
		if err != nil || int64(len(body)) != file.Bytes || hashBytes(body) != file.SHA256 {
			return RecoveryManifest{}, fmt.Errorf("recovery integrity mismatch for %s", file.Path)
		}
		if err = writeRecoveryRootFile(tempRoot, file.Path, body); err != nil {
			return RecoveryManifest{}, err
		}
	}
	bindings, bindingErr := recoveryRecordedRoots(tempRoot, manifest, stateName)
	if bindingErr != nil {
		if requireState {
			return RecoveryManifest{}, bindingErr
		}
		// An absent initial snapshot can have a pending journal. Preserve it
		// without initializing or guessing which operation was applied.
		if _, statErr := tempRoot.Lstat(stateName); !errors.Is(statErr, os.ErrNotExist) {
			return RecoveryManifest{}, bindingErr
		}
		journal, openErr := tempRoot.Open(stateName + ".object-commit")
		if openErr != nil {
			return RecoveryManifest{}, bindingErr
		}
		intent, readErr := readObjectIntent(journal)
		closeErr := journal.Close()
		if readErr != nil || closeErr != nil || intent.State != "pending" {
			return RecoveryManifest{}, errors.Join(bindingErr, readErr, closeErr)
		}
	}
	{
		selection, err := json.Marshal(restoredStateSelection{Version: 1, StateFile: stateName})
		if err != nil {
			return RecoveryManifest{}, err
		}
		if err = writeRecoveryRootFile(tempRoot, restoredStateSelectionFile, selection); errors.Is(err, os.ErrExist) {
			existing, readErr := readRecoveryRootFile(tempRoot, restoredStateSelectionFile, 4096)
			if readErr != nil || !bytes.Equal(existing, selection) {
				return RecoveryManifest{}, ErrInvalid
			}
		} else if err != nil {
			return RecoveryManifest{}, err
		}
	}
	if bindingErr == nil {
		if err = recordRestoredTelemetryBinding(tempRoot, stateName, uint64(tempStat.Dev), uint64(tempStat.Ino)); err != nil {
			return RecoveryManifest{}, err
		}
	}
	for digest := range bindings {
		binding := ".ynx-cloud-restore-roots/" + digest
		if err = writeRecoveryRootFile(tempRoot, binding, nil); errors.Is(err, os.ErrExist) {
			if existing, readErr := readRecoveryRootFile(tempRoot, binding, 0); readErr != nil || len(existing) != 0 {
				return RecoveryManifest{}, ErrInvalid
			}
		} else if err != nil {
			return RecoveryManifest{}, err
		}
	}
	if err = syncRecoveryDirectories(tempRoot); err != nil {
		return RecoveryManifest{}, err
	}
	if err = src.verify(); err != nil {
		return RecoveryManifest{}, err
	}
	if err = dst.verifyAnchor(); err != nil {
		return RecoveryManifest{}, err
	}
	if err = dst.lock.verify(); err != nil {
		return RecoveryManifest{}, err
	}
	var current unix.Stat_t
	if err = unix.Fstatat(int(dst.anchor.Fd()), temp, &current, unix.AT_SYMLINK_NOFOLLOW); err != nil || current.Dev != tempStat.Dev || current.Ino != tempStat.Ino {
		return RecoveryManifest{}, errors.Join(ErrInvalid, err)
	}
	if err = renameRecoveryExclusive(int(dst.anchor.Fd()), temp, filepath.Base(dst.dir)); err != nil {
		return RecoveryManifest{}, err
	}
	if err = dst.anchor.Sync(); err != nil {
		return RecoveryManifest{}, errors.Join(errObjectCommitUnknown, err)
	}
	if err = dst.bind(); err != nil {
		return RecoveryManifest{}, errors.Join(errObjectCommitUnknown, err)
	}
	return manifest, nil
}

// RollbackStateToV1 observes the original source under its owner, and writes a
// new destination relative to its own held directory. It never clears pending.
func RollbackStateToV1(source, destination string) error {
	if strings.TrimSpace(source) == "" || strings.TrimSpace(destination) == "" {
		return ErrInvalid
	}
	srcAbs, err := filepath.Abs(source)
	if err != nil {
		return err
	}
	dstAbs, err := filepath.Abs(destination)
	if err != nil {
		return err
	}
	srcAbs, dstAbs = filepath.Clean(srcAbs), filepath.Clean(dstAbs)
	owners, err := acquireCloudDataOwnerSet(filepath.Dir(srcAbs), filepath.Dir(dstAbs))
	if err != nil {
		return err
	}
	defer closeRecoveryOwners(owners)
	src, err := recoveryOwner(owners, filepath.Dir(srcAbs))
	if err != nil {
		return err
	}
	dst, err := recoveryOwner(owners, filepath.Dir(dstAbs))
	if err != nil {
		return err
	}
	srcName, dstName := filepath.Base(srcAbs), filepath.Base(dstAbs)
	if err = verifyRestoredStateSelection(src, srcName); err != nil {
		return err
	}
	if src == dst && srcName == dstName {
		return ErrInvalid
	}
	journal, err := src.openOriginalRead(srcName + ".object-commit")
	if err == nil {
		intent, readErr := readObjectIntent(journal)
		closeErr := journal.Close()
		if readErr != nil || closeErr != nil || intent.State != "clear" {
			return errors.Join(errObjectCommitUnknown, readErr, closeErr)
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return errors.Join(errObjectCommitUnknown, err)
	}
	f, err := src.openOriginalRead(srcName)
	if err != nil {
		return err
	}
	body, readErr := io.ReadAll(f)
	closeErr := f.Close()
	if readErr != nil || closeErr != nil {
		return errors.Join(readErr, closeErr)
	}
	var state persistentState
	if err = json.Unmarshal(body, &state); err != nil {
		return err
	}
	if state.SchemaVersion != CurrentStateSchemaVersion {
		return errors.New("rollback source is not current schema")
	}
	want, err := stateIntegrity(state)
	if err != nil || want != state.IntegrityHash {
		return errors.New("rollback source integrity verification failed")
	}
	normalize(&state)
	body, err = marshalLegacyState(1, state)
	if err != nil {
		return err
	}
	if err = src.verify(); err != nil {
		return err
	}
	if err = dst.verify(); err != nil {
		return err
	}
	fd, err := unix.Openat(int(dst.data.Fd()), dstName, unix.O_WRONLY|unix.O_CREAT|unix.O_EXCL|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0600)
	if err != nil {
		return err
	}
	out := os.NewFile(uintptr(fd), "cloud-original-rollback")
	n, err := out.Write(body)
	if err == nil && n != len(body) {
		err = io.ErrShortWrite
	}
	if err == nil {
		err = out.Sync()
	}
	closeErr = out.Close()
	if err != nil || closeErr != nil {
		return errors.Join(errObjectCommitUnknown, err, closeErr)
	}
	if err = dst.data.Sync(); err != nil {
		return errors.Join(errObjectCommitUnknown, err)
	}
	if err = src.verify(); err != nil {
		return errors.Join(errObjectCommitUnknown, err)
	}
	if err = dst.verify(); err != nil {
		return errors.Join(errObjectCommitUnknown, err)
	}
	return nil
}
