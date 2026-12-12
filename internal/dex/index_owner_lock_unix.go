//go:build darwin || linux

package dex

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/unix"
)

// AcquireIndexOwnerLock holds a local advisory lock for one canonical target.
// It assumes the resolved owner-controlled directory is not renamed/replaced
// while the process runs. It is not an authorization or anti-rollback mechanism.
func AcquireIndexOwnerLock(target string) (*IndexOwnerLock, error) {
	if strings.TrimSpace(target) == "" {
		return nil, errors.New("index target path is required")
	}
	absolute, err := filepath.Abs(filepath.Clean(target))
	if err != nil {
		return nil, err
	}
	base := filepath.Base(absolute)
	if base == "." || base == string(filepath.Separator) || strings.HasSuffix(base, ".writer.lock") {
		return nil, errors.New("invalid index target name")
	}
	parent := filepath.Dir(absolute)
	if err := os.MkdirAll(parent, 0o700); err != nil {
		return nil, err
	}
	parent, err = filepath.EvalSymlinks(parent)
	if err != nil {
		return nil, err
	}
	var parentStat unix.Stat_t
	if err := unix.Stat(parent, &parentStat); err != nil {
		return nil, err
	}
	if parentStat.Mode&unix.S_IFMT != unix.S_IFDIR || parentStat.Uid != uint32(os.Geteuid()) || parentStat.Mode&0o022 != 0 {
		return nil, errors.New("index parent must be an owner-controlled non-writable directory")
	}
	resolved := filepath.Join(parent, base)
	var targetStat unix.Stat_t
	if err := unix.Lstat(resolved, &targetStat); err != nil && !errors.Is(err, unix.ENOENT) {
		return nil, err
	} else if err == nil && (targetStat.Mode&unix.S_IFMT != unix.S_IFREG || targetStat.Uid != uint32(os.Geteuid()) || targetStat.Nlink != 1) {
		return nil, errors.New("index target must be a single-link owner-controlled regular file")
	}
	lockPath := resolved + ".writer.lock"
	fd, err := unix.Open(lockPath, unix.O_RDWR|unix.O_CREAT|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0o600)
	if err != nil {
		return nil, fmt.Errorf("open local index writer lock: %w", err)
	}
	file := os.NewFile(uintptr(fd), lockPath)
	if file == nil {
		_ = unix.Close(fd)
		return nil, errors.New("cannot hold local index writer lock")
	}
	keep := false
	defer func() {
		if !keep {
			_ = file.Close()
		}
	}()
	var opened, named unix.Stat_t
	if err := unix.Fstat(fd, &opened); err != nil {
		return nil, err
	}
	if opened.Mode&unix.S_IFMT != unix.S_IFREG || opened.Uid != uint32(os.Geteuid()) || opened.Mode&0o077 != 0 || opened.Nlink != 1 {
		return nil, errors.New("unsafe local index writer lock file")
	}
	if err := unix.Flock(fd, unix.LOCK_EX|unix.LOCK_NB); err != nil {
		return nil, fmt.Errorf("local index target is already held: %w", err)
	}
	if err := unix.Lstat(lockPath, &named); err != nil || named.Dev != opened.Dev || named.Ino != opened.Ino || named.Mode&unix.S_IFMT != unix.S_IFREG {
		return nil, errors.New("local index writer lock identity changed")
	}
	keep = true
	return &IndexOwnerLock{file: file, target: resolved}, nil
}
