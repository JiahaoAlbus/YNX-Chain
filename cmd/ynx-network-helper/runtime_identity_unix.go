//go:build darwin || linux

package main

import (
	"os"
	"strconv"
	"syscall"
)

func publicFileIdentityFromPath(path string) (publicFileIdentity, bool) {
	info, err := os.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return publicFileIdentity{}, false
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return publicFileIdentity{}, false
	}
	return publicFileIdentity{Dev: strconv.FormatInt(int64(st.Dev), 10), Ino: strconv.FormatUint(uint64(st.Ino), 10), Size: strconv.FormatInt(info.Size(), 10), Mtime: strconv.FormatInt(info.ModTime().UnixNano(), 10)}, true
}
