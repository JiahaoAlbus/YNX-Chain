//go:build !darwin && !linux

package main

// Unsupported operating systems never attest a selected file identity.
func publicFileIdentityFromPath(string) (publicFileIdentity, bool) {
	return publicFileIdentity{}, false
}
