//go:build !darwin && !linux

package main

import "os"

// Preserve the existing behaviour on platforms without the Unix open contract.
func openOrdinaryInput(path string) (*os.File, error) { return os.Open(path) }
