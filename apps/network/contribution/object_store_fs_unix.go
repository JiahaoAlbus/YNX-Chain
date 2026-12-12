//go:build unix

package contribution

import (
	"golang.org/x/sys/unix"
	"os"
	"syscall"
)

func objectOwnedDirectory(info os.FileInfo) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && stat.Uid == uint32(os.Geteuid()) && info.IsDir()
}
func objectPrivateFile(info os.FileInfo) bool {
	stat, ok := info.Sys().(*syscall.Stat_t)
	return ok && stat.Uid == uint32(os.Geteuid()) && stat.Nlink == 1 && info.Mode().IsRegular() && info.Mode().Perm() == 0600 && info.Mode()&(os.ModeSetuid|os.ModeSetgid) == 0
}
func objectAllocated(info os.FileInfo) (uint64, error) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat.Blocks < 0 {
		return 0, ErrObjectUnavailable
	}
	return uint64(stat.Blocks) * 512, nil
}
func objectAllocationUnit(file *os.File) (uint64, error) {
	var stat unix.Statfs_t
	if e := unix.Fstatfs(int(file.Fd()), &stat); e != nil {
		return 0, e
	}
	unit := uint64(stat.Bsize)
	if unit < 4096 {
		unit = 4096
	}
	return unit, nil
}
