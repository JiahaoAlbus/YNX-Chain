package cloud

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestP04RollbackRejectsDirectCancellationUnknown(t *testing.T) {
	s, upload := directCommitFixture(t)
	calls := 0
	s.cfg.ObjectStore = p04UncertainDirectDelete{directTestStore: s.cfg.ObjectStore.(directTestStore), calls: &calls}
	if _, err := s.CancelDirectUpload(context.Background(), p04Owner, upload.ID); err == nil || calls != 1 {
		t.Fatalf("PUBLIC provider result: %v calls=%d", err, calls)
	}
	path := s.cfg.StatePath
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	dst := filepath.Join(filepath.Dir(path), "PUBLIC-direct-rollback.json")
	err := RollbackStateToV1(path, dst)
	if err == nil || !strings.Contains(err.Error(), "legacy schema cannot retain unknown direct upload") {
		t.Fatalf("lossy direct rollback: %v", err)
	}
	if _, err := os.Lstat(dst); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("lossy destination published: %v", err)
	}
}

func TestP04RollbackRejectsCanceledDirectUpload(t *testing.T) {
	s, upload := directCommitFixture(t)
	if _, err := s.CancelDirectUpload(context.Background(), p04Owner, upload.ID); err != nil {
		t.Fatal(err)
	}
	path := s.cfg.StatePath
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	dst := filepath.Join(filepath.Dir(path), "PUBLIC-canceled-direct-rollback.json")
	err := RollbackStateToV1(path, dst)
	if err == nil || !strings.Contains(err.Error(), "legacy schema cannot safely retain canceled direct upload") {
		t.Fatalf("unsafe canceled rollback: %v", err)
	}
	if _, err := os.Lstat(dst); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("destination published: %v", err)
	}
}

func TestP04RollbackRejectsCompletingMultipart(t *testing.T) {
	dir := t.TempDir()
	store := p04BlockedMultipartRead{LocalObjectStore: LocalObjectStore{Root: filepath.Join(dir, "objects")}, entered: make(chan struct{}), release: make(chan struct{})}
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: store.Root, ObjectStore: store})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	body := []byte("PUBLIC pending")
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "public"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, body, hashBytes(body)); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { _, err := s.CompleteMultipart(context.Background(), p04Owner, u.ID, []int{1}); done <- err }()
	<-store.entered
	s.mu.Lock()
	_, rollbackErr := marshalLegacyState(1, s.state)
	s.mu.Unlock()
	close(store.release)
	if err = <-done; err != nil {
		t.Fatal(err)
	}
	if rollbackErr == nil || !strings.Contains(rollbackErr.Error(), "legacy schema cannot retain unknown multipart completion") {
		t.Fatalf("lossy multipart rollback: %v", rollbackErr)
	}
}
