//go:build !darwin && !linux

package cloud

func renameRecoveryExclusive(parent int, from, to string) error {
	return ErrInvalid
}
