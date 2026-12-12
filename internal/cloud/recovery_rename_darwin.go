//go:build darwin

package cloud

import "golang.org/x/sys/unix"

func renameRecoveryExclusive(parent int, from, to string) error {
	return unix.RenameatxNp(parent, from, parent, to, unix.RENAME_EXCL)
}
