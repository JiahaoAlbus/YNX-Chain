//go:build darwin

package ownednode

import (
	"golang.org/x/sys/unix"
	"os"
)

// A failed full sync remains uncertain and blocks original publication.
func syncOriginalStopFile(f *os.File) error {
	if err := f.Sync(); err != nil {
		return err
	}
	_, err := unix.FcntlInt(f.Fd(), unix.F_FULLFSYNC, 0)
	return err
}
