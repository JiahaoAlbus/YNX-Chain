//go:build !darwin && !linux

package dex

import "errors"

func AcquireIndexOwnerLock(string) (*IndexOwnerLock, error) {
	return nil, errors.New("local index writer exclusion is not supplied on this platform")
}
