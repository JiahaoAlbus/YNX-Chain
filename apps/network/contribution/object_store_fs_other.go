//go:build !unix

package contribution

import "os"

func objectOwnedDirectory(os.FileInfo) bool         { return false }
func objectPrivateFile(os.FileInfo) bool            { return false }
func objectAllocated(os.FileInfo) (uint64, error)   { return 0, ErrObjectUnavailable }
func objectAllocationUnit(*os.File) (uint64, error) { return 0, ErrObjectUnavailable }
