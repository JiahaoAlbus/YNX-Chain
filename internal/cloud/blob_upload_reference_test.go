package cloud

import (
	"bufio"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestP04DeleteFilePreservesActiveMultipartPart(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	body := []byte("PUBLIC shared scoped content")
	obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "public", Content: body})
	if err != nil {
		t.Fatal(err)
	}
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "upload"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	part, err := s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, body, hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	ref := s.state.Versions[obj.ID][0].BlobPath
	s.mu.Unlock()
	if ref != part.Ref {
		t.Fatal("PUBLIC fixture did not share actual scoped reference")
	}
	if _, err = s.SetTrash(p04Owner, obj.ID, true); err != nil {
		t.Fatal(err)
	}
	if err = s.DeleteObject(p04Owner, obj.ID); err != nil {
		t.Fatal(err)
	}
	completed, err := s.CompleteMultipart(context.Background(), p04Owner, u.ID, []int{1})
	if err != nil || completed.Hash != hashBytes(body) {
		t.Fatalf("active part lost after file deletion: %+v %v", completed, err)
	}
}

func TestP04CancelDirectPreservesCommittedSharedObject(t *testing.T) {
	s, first := directCommitFixture(t)
	t.Cleanup(func() { _ = s.Close() })
	obj, err := s.CompleteDirectUpload(context.Background(), p04Owner, first.ID)
	if err != nil {
		t.Fatal(err)
	}
	body := []byte("PUBLIC direct original")
	second, _, err := s.InitiateDirectUpload(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "second"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.CancelDirectUpload(context.Background(), p04Owner, second.ID); err != nil {
		t.Fatal(err)
	}
	_, got, err := s.Content(p04Owner, obj.ID, 0)
	if err != nil || string(got) != string(body) {
		t.Fatalf("cancel removed committed shared bytes: %q %v", got, err)
	}
}

func TestP04DirectDeleteExcludesSameHashOnly(t *testing.T) {
	s, u := directCommitFixture(t)
	t.Cleanup(func() { _ = s.Close() })
	store := p04BlockedDirectDelete{directTestStore: s.cfg.ObjectStore.(directTestStore), entered: make(chan struct{}), release: make(chan struct{})}
	s.cfg.ObjectStore = store
	done := make(chan error, 1)
	go func() { _, err := s.CancelDirectUpload(context.Background(), p04Owner, u.ID); done <- err }()
	<-store.entered
	_, sameErr := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "same", Content: []byte("PUBLIC direct original")})
	other, otherErr := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "independent", Content: []byte("PUBLIC independent")})
	close(store.release)
	cancelErr := <-done
	if !errors.Is(sameErr, ErrInvalid) || otherErr != nil || other.ID == "" || cancelErr != nil {
		t.Fatalf("content reservation same=%v independent=%v cancel=%v", sameErr, otherErr, cancelErr)
	}
}

func TestP04RetryDeleteRejectsLiveReference(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	obj := p04File(t, s, p04Owner)
	count := 0
	s.cfg.ObjectStore = p04EraseCountStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}, deletes: &count}
	s.mu.Lock()
	v := s.state.Versions[obj.ID][0]
	s.state.BlobDeletions["PUBLIC-retry"] = BlobDeletion{ID: "PUBLIC-retry", Product: "cloud", Owner: p04Owner, Ref: v.BlobPath, Hash: v.Hash, Status: "pending"}
	s.mu.Unlock()
	if _, err := s.RetryBlobDeletion(context.Background(), p04Owner, "cloud", "PUBLIC-retry"); !errors.Is(err, ErrInvalid) || count != 0 {
		t.Fatalf("live reference deletion: %v calls=%d", err, count)
	}
}

type p04BlockedPartPut struct {
	ObjectStore
	scoped  ScopedObjectStore
	entered chan struct{}
	release chan struct{}
}

func (s p04BlockedPartPut) PutScoped(ctx context.Context, scope, hash string, body []byte) (string, error) {
	ref, err := s.scoped.PutScoped(ctx, scope, hash, body)
	close(s.entered)
	<-s.release
	return ref, err
}

func TestP04DeleteFilePreservesPartBeingWritten(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	body := []byte("PUBLIC in-flight content")
	obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "public", Content: body})
	if err != nil {
		t.Fatal(err)
	}
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "upload"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	base := s.cfg.ObjectStore
	store := p04BlockedPartPut{ObjectStore: base, scoped: base.(ScopedObjectStore), entered: make(chan struct{}), release: make(chan struct{})}
	s.cfg.ObjectStore = store
	done := make(chan error, 1)
	go func() {
		_, err := s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, body, hashBytes(body))
		done <- err
	}()
	<-store.entered
	_, trashErr := s.SetTrash(p04Owner, obj.ID, true)
	deleteErr := s.DeleteObject(p04Owner, obj.ID)
	close(store.release)
	putErr := <-done
	if trashErr != nil || deleteErr != nil || putErr != nil {
		t.Fatalf("trash=%v delete=%v part=%v", trashErr, deleteErr, putErr)
	}
	// Restore the ordinary store so the completion write does not block.
	s.cfg.ObjectStore = base
	completed, err := s.CompleteMultipart(context.Background(), p04Owner, u.ID, []int{1})
	if err != nil || completed.Hash != hashBytes(body) {
		t.Fatalf("in-flight part lost: %+v %v", completed, err)
	}
}

type p04UnknownObjectDelete struct {
	ObjectStore
	calls *int
}

func (s p04UnknownObjectDelete) Delete(context.Context, string, string) error {
	*s.calls++
	return errors.New("PUBLIC unknown provider result")
}

func TestP04DeleteObjectUnknownIsNotRetried(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	obj := p04File(t, s, p04Owner)
	if _, err := s.SetTrash(p04Owner, obj.ID, true); err != nil {
		t.Fatal(err)
	}
	calls := 0
	s.cfg.ObjectStore = p04UnknownObjectDelete{ObjectStore: s.cfg.ObjectStore, calls: &calls}
	if err := s.DeleteObject(p04Owner, obj.ID); err == nil || calls != 1 {
		t.Fatalf("original delete: %v calls=%d", err, calls)
	}
	records, err := s.BlobDeletions(p04Owner, "cloud")
	if err != nil || len(records) != 1 || records[0].Status != "provider-unknown" {
		t.Fatalf("original outcome: %+v %v", records, err)
	}
	if _, err = s.RetryBlobDeletion(context.Background(), p04Owner, "cloud", records[0].ID); !errors.Is(err, ErrProviderDeletionUnknown) || calls != 1 {
		t.Fatalf("unknown deletion replayed: %v calls=%d", err, calls)
	}
	cfg := s.cfg
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = reopened.Close() })
	if _, err = reopened.RetryBlobDeletion(context.Background(), p04Owner, "cloud", records[0].ID); !errors.Is(err, ErrProviderDeletionUnknown) || calls != 1 {
		t.Fatalf("cold unknown deletion replayed: %v calls=%d", err, calls)
	}
}

func TestP04DeleteObjectKillRetainsUnknown(t *testing.T) {
	if os.Getenv("P04_OBJECT_DELETE_CHILD") == "1" {
		dir := os.Getenv("P04_OBJECT_DELETE_DIR")
		store := p04BlockingEraseStore{LocalObjectStore{Root: filepath.Join(dir, "objects")}}
		s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: store.Root, ObjectStore: store})
		if err != nil {
			os.Exit(21)
		}
		obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "public", Content: []byte("PUBLIC")})
		if err != nil {
			os.Exit(22)
		}
		if _, err = s.SetTrash(p04Owner, obj.ID, true); err != nil {
			os.Exit(23)
		}
		_ = s.DeleteObject(p04Owner, obj.ID)
		os.Exit(24)
	}
	dir := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(exe, "-test.run=^TestP04DeleteObjectKillRetainsUnknown$")
	cmd.Env = []string{"P04_OBJECT_DELETE_CHILD=1", "P04_OBJECT_DELETE_DIR=" + dir}
	in, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = in.Close()
		if cmd.ProcessState == nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	})
	line, err := bufio.NewReader(out).ReadString('\n')
	if err != nil || line != "PUBLIC_DELETE_ENTERED\n" {
		t.Fatalf("provider entry: %q %v", line, err)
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
	t.Cleanup(func() { _ = s.Close() })
	records, err := s.BlobDeletions(p04Owner, "cloud")
	if err != nil || len(records) != 1 || records[0].Status != "provider-unknown" {
		t.Fatalf("cold original: %+v %v", records, err)
	}
	if _, err = s.RetryBlobDeletion(context.Background(), p04Owner, "cloud", records[0].ID); !errors.Is(err, ErrProviderDeletionUnknown) || count != 0 {
		t.Fatalf("cold replay: %v calls=%d", err, count)
	}
}
