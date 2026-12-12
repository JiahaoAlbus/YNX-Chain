//go:build unix

package contribution

import (
	"io"
	"os"

	"golang.org/x/sys/unix"
)

func readHistorySnapshot(path string, expected os.FileInfo) ([]byte, error) {
	if !expected.Mode().IsRegular() || expected.Mode().Perm()&0077 != 0 ||
		expected.Size() < 0 || expected.Size() > maxResourceHistoryJournalBytes {
		return nil, ErrHistoryUnavailable
	}
	fd, err := unix.Open(path, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_NONBLOCK|unix.O_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	file := os.NewFile(uintptr(fd), path)
	defer file.Close()

	opened, err := file.Stat()
	if err != nil || !sameHistorySnapshot(expected, opened) {
		return nil, ErrHistoryUnavailable
	}
	raw, err := io.ReadAll(io.LimitReader(file, maxResourceHistoryJournalBytes+1))
	if err != nil || int64(len(raw)) != expected.Size() {
		return nil, ErrHistoryUnavailable
	}
	after, err := file.Stat()
	if err != nil || !sameHistorySnapshot(expected, after) {
		return nil, ErrHistoryUnavailable
	}
	return raw, nil
}
