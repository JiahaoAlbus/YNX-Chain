package cloud

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"
)

func TestP04LifecycleCopyProtectsActiveMultipart(t *testing.T) {
	dir := t.TempDir()
	store := &lifecycleTestStore{LocalObjectStore: LocalObjectStore{Root: filepath.Join(dir, "objects")}}
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: store.Root, ObjectStore: store})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	body := []byte("PUBLIC shared lifecycle")
	obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "original", Content: body})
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
	if part.Ref != ref {
		t.Fatal("PUBLIC fixture did not share exact storage ref")
	}
	transition, err := s.TransitionStorageClass(context.Background(), p04Owner, "cloud", obj.ID, StorageClassCold)
	if err != nil {
		t.Fatal(err)
	}
	if !transition.CopyRequired || transition.ResultRef == ref {
		t.Fatalf("active multipart not isolated: copy=%v", transition.CopyRequired)
	}
	completed, err := s.CompleteMultipart(context.Background(), p04Owner, u.ID, []int{1})
	if err != nil || completed.Hash != hashBytes(body) {
		t.Fatalf("multipart after transition: %+v %v", completed, err)
	}
}

type p04DirectLifecycleStore struct {
	*lifecycleTestStore
	body []byte
}

func (s p04DirectLifecycleStore) Presign(ctx context.Context, req DirectUploadRequest) (DirectUploadPlan, error) {
	ref, err := s.PutScoped(ctx, req.Scope, req.Hash, s.body)
	return DirectUploadPlan{Method: "PUT", URL: "http://127.0.0.1/PUBLIC", Ref: ref, ExpiresAt: time.Now().Add(time.Minute)}, err
}

func (s p04DirectLifecycleStore) VerifyDirect(ctx context.Context, ref, hash string, size int64) (DirectUploadVerification, error) {
	body, err := s.Get(ctx, ref, hash)
	return DirectUploadVerification{Verified: err == nil && int64(len(body)) == size, Hash: hash, Size: size, ScanStatus: "accepted"}, err
}

func TestP04LifecycleCopyProtectsActiveDirect(t *testing.T) {
	dir := t.TempDir()
	body := []byte("PUBLIC direct lifecycle")
	store := p04DirectLifecycleStore{lifecycleTestStore: &lifecycleTestStore{LocalObjectStore: LocalObjectStore{Root: filepath.Join(dir, "objects")}}, body: body}
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: store.Root, ObjectStore: store})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "original", Content: body})
	if err != nil {
		t.Fatal(err)
	}
	u, _, err := s.InitiateDirectUpload(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "direct"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	ref := s.state.Versions[obj.ID][0].BlobPath
	directRef := s.state.DirectUploads[u.ID].ProviderRef
	s.mu.Unlock()
	if ref != directRef {
		t.Fatal("PUBLIC fixture did not share exact storage ref")
	}
	transition, err := s.TransitionStorageClass(context.Background(), p04Owner, "cloud", obj.ID, StorageClassCold)
	if err != nil || !transition.CopyRequired || transition.ResultRef == ref {
		t.Fatalf("direct reference not isolated: copy=%v err=%v", transition.CopyRequired, err)
	}
	completed, err := s.CompleteDirectUpload(context.Background(), p04Owner, u.ID)
	if err != nil || completed.Hash != hashBytes(body) {
		t.Fatalf("direct after transition: %+v %v", completed, err)
	}
}

func TestP04LifecycleUnresolvedBlocksOnlySameHashWriter(t *testing.T) {
	dir := t.TempDir()
	started, release := make(chan struct{}), make(chan struct{})
	store := &lifecycleTestStore{LocalObjectStore: LocalObjectStore{Root: filepath.Join(dir, "objects")}, started: started, release: release}
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: store.Root, ObjectStore: store})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	body := []byte("PUBLIC lifecycle hash")
	obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "original", Content: body})
	if err != nil {
		t.Fatal(err)
	}
	peer, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "same-hash peer", Content: body})
	if err != nil {
		t.Fatal(err)
	}
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "upload"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		_, err := s.TransitionStorageClass(context.Background(), p04Owner, "cloud", obj.ID, StorageClassCold)
		done <- err
	}()
	<-started
	_, sameErr := s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, body, hashBytes(body))
	secondDone := make(chan error, 1)
	go func() {
		_, err := s.TransitionStorageClass(context.Background(), p04Owner, "cloud", peer.ID, StorageClassArchive)
		secondDone <- err
	}()
	var secondErr error
	var secondReturned bool
	select {
	case secondErr = <-secondDone:
		secondReturned = true
	case <-time.After(2 * time.Second):
	}
	other, otherErr := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "independent", Content: []byte("PUBLIC other hash")})
	close(release)
	transitionErr := <-done
	if !secondReturned {
		secondErr = <-secondDone
	}
	if !errors.Is(sameErr, ErrInvalid) || !secondReturned || !errors.Is(secondErr, ErrStorageTransitionUnknown) || otherErr != nil || other.ID == "" || transitionErr != nil {
		t.Fatalf("same=%v secondReturned=%v second=%v independent=%v transition=%v", sameErr, secondReturned, secondErr, otherErr, transitionErr)
	}
}

type p04LifecycleBlockedPartStore struct {
	*lifecycleTestStore
	entered chan struct{}
	release chan struct{}
}

func (s p04LifecycleBlockedPartStore) PutScoped(ctx context.Context, scope, hash string, body []byte) (string, error) {
	ref, err := s.lifecycleTestStore.PutScoped(ctx, scope, hash, body)
	close(s.entered)
	<-s.release
	return ref, err
}

func TestP04LifecycleWaitsForSameHashPartPublication(t *testing.T) {
	dir := t.TempDir()
	base := &lifecycleTestStore{LocalObjectStore: LocalObjectStore{Root: filepath.Join(dir, "objects")}}
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: base.Root, ObjectStore: base})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	body := []byte("PUBLIC in flight lifecycle")
	obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "original", Content: body})
	if err != nil {
		t.Fatal(err)
	}
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "upload"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	store := p04LifecycleBlockedPartStore{lifecycleTestStore: base, entered: make(chan struct{}), release: make(chan struct{})}
	s.cfg.ObjectStore = store
	done := make(chan error, 1)
	go func() {
		_, err := s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, body, hashBytes(body))
		done <- err
	}()
	<-store.entered
	_, transitionErr := s.TransitionStorageClass(context.Background(), p04Owner, "cloud", obj.ID, StorageClassCold)
	close(store.release)
	partErr := <-done
	if !errors.Is(transitionErr, ErrInvalid) || partErr != nil {
		t.Fatalf("transition=%v part=%v", transitionErr, partErr)
	}
	base.mu.Lock()
	calls := len(base.calls)
	base.mu.Unlock()
	if calls != 0 {
		t.Fatalf("provider entered while part was unpublished: %d", calls)
	}
	s.cfg.ObjectStore = base
	transition, err := s.TransitionStorageClass(context.Background(), p04Owner, "cloud", obj.ID, StorageClassCold)
	if err != nil || !transition.CopyRequired {
		t.Fatalf("published part not isolated: copy=%v err=%v", transition.CopyRequired, err)
	}
}
