package cloud

import (
	"errors"
	"os"
	"path/filepath"
	"syscall"

	"golang.org/x/sys/unix"
)

var errCloudStateWriterBusy = errors.New("cloud state writer is already held")

// This primitive is intentionally not wired to Service yet. The physical
// owner must outlive all exposed Service borrowers and detached writers.
type cloudStateWriterLock struct {
	file      *os.File
	statePath string
}

// The stable sidecar is never removed: unlinking a locked inode permits a
// second independently locked inode. Parent aliases resolve to the same path.
func acquireCloudStateWriterLock(path string) (*cloudStateWriterLock, error) {
	if !filepath.IsAbs(path) || filepath.Clean(path) != path || filepath.Base(path) == "." {
		return nil, ErrInvalid
	}
	dir, err := filepath.EvalSymlinks(filepath.Dir(path))
	if err != nil {
		return nil, err
	}
	statePath := filepath.Join(dir, filepath.Base(path))
	if err = checkCloudStateTarget(statePath); err != nil {
		return nil, err
	}
	fd, err := unix.Open(statePath+".writer.lock", unix.O_RDWR|unix.O_CREAT|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0600)
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(fd), "cloud-state-writer")
	good := false
	defer func() {
		if !good {
			_ = f.Close()
		}
	}()
	if err = checkCloudWriterLockFile(f, statePath+".writer.lock"); err != nil {
		return nil, err
	}
	if err = unix.Flock(fd, unix.LOCK_EX|unix.LOCK_NB); err != nil {
		if errors.Is(err, unix.EWOULDBLOCK) || errors.Is(err, unix.EAGAIN) {
			return nil, errCloudStateWriterBusy
		}
		return nil, err
	}
	if err = checkCloudWriterLockFile(f, statePath+".writer.lock"); err != nil {
		return nil, err
	}
	if err = checkCloudStateTarget(statePath); err != nil {
		return nil, err
	}
	good = true
	return &cloudStateWriterLock{file: f, statePath: statePath}, nil
}

func checkCloudStateTarget(path string) error {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !info.Mode().IsRegular() || st.Nlink != 1 || st.Uid != uint32(os.Getuid()) {
		return ErrInvalid
	}
	return nil
}

func checkCloudWriterLockFile(f *os.File, name string) error {
	held, err := f.Stat()
	if err != nil {
		return err
	}
	named, err := os.Lstat(name)
	if err != nil {
		return err
	}
	st, ok := held.Sys().(*syscall.Stat_t)
	if !ok || !held.Mode().IsRegular() || held.Mode().Perm() != 0600 || st.Nlink != 1 || st.Uid != uint32(os.Getuid()) || !os.SameFile(held, named) {
		return ErrInvalid
	}
	return nil
}

// A caller must stop using the state if the named inode or target changed.
// This check alone is not a substitute for binding every write to the owner.
func (l *cloudStateWriterLock) verify() error {
	if l == nil || l.file == nil {
		return ErrInvalid
	}
	if err := checkCloudWriterLockFile(l.file, l.statePath+".writer.lock"); err != nil {
		return err
	}
	return checkCloudStateTarget(l.statePath)
}

func (l *cloudStateWriterLock) Close() error {
	if l == nil || l.file == nil {
		return ErrInvalid
	}
	err := l.file.Close()
	l.file = nil
	return err
}
