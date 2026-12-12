package cloud

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
)

type p04MutationAfterRead struct {
	reader io.Reader
	mutate func() error
	done   bool
}

func (r *p04MutationAfterRead) Read(p []byte) (int, error) {
	n, err := r.reader.Read(p)
	if n > 0 && !r.done {
		r.done = true
		if e := r.mutate(); e != nil {
			return n, e
		}
	}
	return n, err
}

func TestP04StagedHashWindowRejectsRewriteWithRestoredMtime(t *testing.T) {
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "artifact.mjs")
	original := []byte("PUBLIC approved artifact")
	replacement := []byte("PUBLIC altered  artifact")
	if len(original) != len(replacement) {
		t.Fatal("test selection differs in size")
	}
	if err := os.WriteFile(path, original, 0444); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(original)
	a, err := openIDEStagedBytes(path, int64(len(original)), hex.EncodeToString(sum[:]))
	if err != nil {
		t.Fatal(err)
	}
	defer a.file.Close()
	if err := a.verify(); err != nil {
		t.Fatalf("unchanged original rejected: %v", err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	reader := &p04MutationAfterRead{reader: io.NewSectionReader(a.file, 0, int64(len(original))), mutate: func() error {
		if e := os.Chmod(path, 0600); e != nil {
			return e
		}
		if e := os.WriteFile(path, replacement, 0600); e != nil {
			return e
		}
		if e := os.Chmod(path, 0444); e != nil {
			return e
		}
		return os.Chtimes(path, info.ModTime(), info.ModTime())
	}}
	if err := a.verifyFrom(reader); !reader.done || !errors.Is(err, ErrIDEArtifactInput) {
		t.Fatalf("same-size rewrite after read accepted: entered=%v error=%v", reader.done, err)
	}
	if a.verified != nil {
		t.Fatal("failed verification retained an older verified snapshot")
	}
}
