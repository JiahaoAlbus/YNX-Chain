package receipt

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
)

func pinnedPublicFile(path, pin string, limit int64) ([]byte, error) {
	if !filepath.IsAbs(path) {
		return nil, errors.New("absolute pinned public file required")
	}
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() <= 0 || info.Size() > limit || info.Mode().Perm()&0022 != 0 {
		return nil, errors.New("unsafe public file or bound")
	}
	f, err := openPinnedPublicFile(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	same := func(other os.FileInfo) bool {
		return os.SameFile(info, other) && other.Mode() == info.Mode() &&
			other.Size() == info.Size() && other.ModTime().Equal(info.ModTime())
	}
	opened, err := f.Stat()
	if err != nil || !same(opened) {
		return nil, errors.New("public file replaced")
	}
	raw, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || int64(len(raw)) != info.Size() {
		return nil, errors.New("public file changed or exceeded bound")
	}
	after, err := f.Stat()
	if err != nil || !same(after) {
		return nil, errors.New("public file changed")
	}
	named, err := os.Lstat(path)
	if err != nil || !same(named) {
		return nil, errors.New("public file path changed")
	}
	h := sha256.Sum256(raw)
	if hex.EncodeToString(h[:]) != pin {
		return nil, errors.New("independent file digest mismatch")
	}
	return raw, nil
}
