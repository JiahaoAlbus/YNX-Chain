//go:build linux

package ownednode

import "os"

func syncOriginalStopFile(f *os.File) error { return f.Sync() }
