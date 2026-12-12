package cloud

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type p04BlockingEraseStore struct{ LocalObjectStore }

func (s p04BlockingEraseStore) Delete(context.Context, string, string) error {
	fmt.Println("PUBLIC_DELETE_ENTERED")
	_, _ = io.Copy(io.Discard, os.Stdin)
	return errors.New("PUBLIC provider interrupted")
}

func TestP04EraseProviderKilledAfterEntryRemainsUnknown(t *testing.T) {
	if os.Getenv("P04_ERASE_CHILD") == "1" {
		dir := os.Getenv("P04_ERASE_DIR")
		store := p04BlockingEraseStore{LocalObjectStore{Root: filepath.Join(dir, "objects")}}
		s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: store.Root, ObjectStore: store})
		if err != nil {
			os.Exit(21)
		}
		if _, err = s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")}); err != nil {
			os.Exit(22)
		}
		_, _ = s.EraseProductData(context.Background(), p04Owner, "cloud")
		os.Exit(23)
	}
	dir := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestP04EraseProviderKilledAfterEntryRemainsUnknown$")
	cmd.Env = []string{"P04_ERASE_CHILD=1", "P04_ERASE_DIR=" + dir}
	in, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	defer in.Close()
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if cmd.ProcessState == nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	})
	line, err := bufio.NewReader(out).ReadString('\n')
	if err != nil || line != "PUBLIC_DELETE_ENTERED\n" {
		t.Fatalf("provider not entered: %q %v", line, err)
	}
	if err = cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = cmd.Wait()
	count := 0
	store := p04EraseCountStore{LocalObjectStore: LocalObjectStore{Root: filepath.Join(dir, "objects")}, deletes: &count}
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: store.Root, ObjectStore: store})
	if err != nil {
		t.Fatal(err)
	}
	deletions, err := s.BlobDeletions(p04Owner, "cloud")
	if err != nil || len(deletions) != 1 || deletions[0].Status != "provider-unknown" {
		t.Fatalf("cold deletion: %+v %v", deletions, err)
	}
	receipts, err := s.DataErasureReceipts(p04Owner, "cloud")
	if err != nil || len(receipts) != 1 || receipts[0].Status != "logical-erasure-complete-provider-deletion-unknown" {
		t.Fatalf("cold receipt: %+v %v", receipts, err)
	}
	if _, err = s.RetryBlobDeletion(context.Background(), p04Owner, "cloud", deletions[0].ID); !errors.Is(err, ErrProviderDeletionUnknown) || count != 0 {
		t.Fatalf("cold replay: %v calls=%d", err, count)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	legacy := filepath.Join(dir, "legacy.json")
	if err = RollbackStateToV1(s.cfg.StatePath, legacy); err == nil || !strings.Contains(err.Error(), "unknown provider deletion") {
		t.Fatalf("legacy rollback did not reject unknown provider deletion: %v", err)
	}
	if _, err = os.Lstat(legacy); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("legacy rollback wrote destination: %v", err)
	}
}

type p04EraseCountStore struct {
	LocalObjectStore
	deletes *int
	fail    bool
}

func (s p04EraseCountStore) Delete(ctx context.Context, ref, hash string) error {
	*s.deletes++
	if s.fail {
		return errors.New("PUBLIC provider result lost")
	}
	return s.LocalObjectStore.Delete(ctx, ref, hash)
}

func TestP04EraseProviderUnknownIsNotReplayedAfterRestart(t *testing.T) {
	s := p04Service(t)
	_ = p04File(t, s, p04Owner)
	count := 0
	s.cfg.ObjectStore = p04EraseCountStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}, deletes: &count, fail: true}
	receipt, err := s.EraseProductData(context.Background(), p04Owner, "cloud")
	if err != nil || count != 1 || receipt.PendingBlobs != 1 || receipt.Status != "logical-erasure-complete-provider-deletion-unknown" {
		t.Fatalf("erasure result: %+v %v calls=%d", receipt, err, count)
	}
	deletions, err := s.BlobDeletions(p04Owner, "cloud")
	if err != nil || len(deletions) != 1 || deletions[0].Status != "provider-unknown" {
		t.Fatalf("unknown deletion: %+v %v", deletions, err)
	}
	if _, err = s.RetryBlobDeletion(context.Background(), p04Owner, "cloud", deletions[0].ID); !errors.Is(err, ErrProviderDeletionUnknown) || count != 1 {
		t.Fatalf("unknown deletion replay: %v calls=%d", err, count)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(s.cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if _, err = reopened.RetryBlobDeletion(context.Background(), p04Owner, "cloud", deletions[0].ID); !errors.Is(err, ErrProviderDeletionUnknown) || count != 1 {
		t.Fatalf("cold unknown deletion replay: %v calls=%d", err, count)
	}
}

func TestP04DeletionRetryProviderUnknownIsNotReplayed(t *testing.T) {
	s := p04Service(t)
	object := p04File(t, s, p04Owner)
	count := 0
	s.cfg.ObjectStore = p04EraseCountStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}, deletes: &count, fail: true}
	s.mu.Lock()
	unusedHash := hashBytes([]byte("PUBLIC orphan"))
	unusedRef, putErr := s.putObjectBlob(context.Background(), p04Owner, "cloud", unusedHash, []byte("PUBLIC orphan"))
	if putErr != nil {
		s.mu.Unlock()
		t.Fatal(putErr)
	}
	s.state.BlobDeletions["PUBLIC-deletion"] = BlobDeletion{ID: "PUBLIC-deletion", Product: "cloud", Owner: p04Owner, Ref: unusedRef, Hash: unusedHash, Status: "pending"}
	err := s.persist("PUBLIC.deletion.fixture", p04Owner, object.ID, nil)
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.RetryBlobDeletion(context.Background(), p04Owner, "cloud", "PUBLIC-deletion"); !errors.Is(err, ErrProviderDeletionUnknown) || count != 1 {
		t.Fatalf("provider outcome: %v calls=%d", err, count)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(s.cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if _, err = reopened.RetryBlobDeletion(context.Background(), p04Owner, "cloud", "PUBLIC-deletion"); !errors.Is(err, ErrProviderDeletionUnknown) || count != 1 {
		t.Fatalf("cold retry: %v calls=%d", err, count)
	}
}

func TestP04ErasePrepareUnknownDoesNotCallProvider(t *testing.T) {
	s := p04Service(t)
	_ = p04File(t, s, p04Owner)
	count := 0
	s.cfg.ObjectStore = p04EraseCountStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}, deletes: &count}
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC erasure prepare sync failure") }
	if _, err := s.EraseProductData(context.Background(), p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("uncertain prepare: %v", err)
	}
	if count != 0 {
		t.Fatalf("provider called %d times before prepare was confirmed", count)
	}
	if _, err := s.EraseProductData(context.Background(), p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) || count != 0 {
		t.Fatalf("uncertain erasure was replayed: %v calls=%d", err, count)
	}
	s.cfg.stateDirectorySync = nil
	got, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || got.Action != "data.erase.prepare" || got.Outcome != "COMMITTED" {
		t.Fatalf("original prepare: %+v %v", got, err)
	}
	if count != 0 {
		t.Fatal("observation called provider")
	}
}
