package cloud

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type p04PartFailStore struct {
	ObjectStore
	calls atomic.Int32
	cause error
}

func TestP04MultipartPartOriginalUnknownProtectsExistingBlob(t *testing.T) {
	s := p04Service(t)
	dir := filepath.Dir(s.cfg.StatePath)
	body := []byte("PUBLIC shared blob")
	object, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: body})
	if err != nil {
		t.Fatal(err)
	}
	ref := s.state.Versions[object.ID][0].BlobPath
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PART"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	cause := errors.New("PUBLIC original put uncertain")
	store := &p04PartFailStore{ObjectStore: s.cfg.ObjectStore, cause: cause}
	s.cfg.ObjectStore = store
	if _, err = s.putMultipartPartOriginal(context.Background(), p04Owner, u.ID, "PUBLIC_PART_REQUEST_333333", 1, body, hashBytes(body)); !errors.Is(err, cause) {
		t.Fatal(err)
	}
	if obs, e := s.observeMultipartPartOriginal(p04Owner, "cloud", "PUBLIC_PART_REQUEST_333333"); e != nil || obs.Outcome != "UNKNOWN" || obs.CloudRecord != "INTENT_RECORDED" || obs.Selection == nil || obs.Selection.TargetSHA256 != hashBytes(body) {
		t.Fatal("existing same-hash blob claimed provider result", obs, e)
	}
	if _, err = s.SetTrash(p04Owner, object.ID, true); err != nil {
		t.Fatal(err)
	}
	if err = s.DeleteObject(p04Owner, object.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(ref); err != nil {
		t.Fatal("unknown original lost shared blob", err)
	}
	records, err := s.BlobDeletions(p04Owner, "cloud")
	if err != nil || len(records) != 1 || records[0].Status != "pending" || records[0].OriginalObjectID != object.ID {
		t.Fatal("deferred original cleanup missing", records, err)
	}
	if _, err = s.RetryBlobDeletion(context.Background(), p04Owner, "cloud", records[0].ID); !errors.Is(err, ErrInvalid) {
		t.Fatal("unknown original allowed physical deletion", err)
	}
	if _, err = os.Stat(ref); err != nil {
		t.Fatal("unknown original lost shared blob after retry", err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if _, err = os.Stat(ref); err != nil {
		t.Fatal("cold unknown lost blob", err)
	}
	if obs, e := s.observeMultipartPartOriginal(p04Owner, "cloud", "PUBLIC_PART_REQUEST_333333"); e != nil || obs.Outcome != "UNKNOWN" {
		t.Fatal(obs, e)
	}
	cold, err := s.BlobDeletions(p04Owner, "cloud")
	if err != nil || len(cold) != 1 || cold[0].ID != records[0].ID || cold[0].Status != "pending" {
		t.Fatal("cold cleanup differs", cold, err)
	}
	if _, err = s.RetryBlobDeletion(context.Background(), p04Owner, "cloud", cold[0].ID); !errors.Is(err, ErrInvalid) {
		t.Fatal("cold unknown allowed deletion", err)
	}
	if _, err = os.Stat(ref); err != nil {
		t.Fatal("cold retry removed unknown original", err)
	}
}

func TestP04MultipartCompletionOriginalConcurrentHolder(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	body := []byte("PUBLIC selected")
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, body, hashBytes(body)); err != nil {
		t.Fatal(err)
	}
	scanner := &p04WaitScanner{entered: make(chan struct{}), release: make(chan struct{})}
	s.cfg.Scanner = scanner
	var once sync.Once
	t.Cleanup(func() { once.Do(func() { close(scanner.release) }) })
	done := make(chan error, 1)
	go func() {
		_, e := s.completeMultipartOriginal(context.Background(), p04Owner, u.ID, "PUBLIC_COMPLETE_REQUEST_123", []int{1})
		done <- e
	}()
	select {
	case <-scanner.entered:
	case <-time.After(5 * time.Second):
		t.Fatal("original did not enter scanner")
	}
	if _, err = s.completeMultipartOriginal(context.Background(), p04Owner, u.ID, "PUBLIC_OTHER_REQUEST_12345", []int{1}); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("competing original entered", err)
	}
	if _, err = s.CompleteMultipart(context.Background(), p04Owner, u.ID, []int{1}); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("competing legacy completion entered", err)
	}
	once.Do(func() { close(scanner.release) })
	select {
	case err = <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("original did not finish")
	}
	if len(s.state.Objects) != 1 {
		t.Fatal("unexpected object count", len(s.state.Objects))
	}
}

func (p *p04PartFailStore) Put(context.Context, string, []byte) (string, error) {
	p.calls.Add(1)
	return "", p.cause
}

func TestP04MultipartPartOriginalProviderUnknownNeverReplays(t *testing.T) {
	s := p04Service(t)
	dir := filepath.Dir(s.cfg.StatePath)
	body := []byte("PUBLIC part")
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	cause := errors.New("PUBLIC provider response lost")
	store := &p04PartFailStore{ObjectStore: s.cfg.ObjectStore, cause: cause}
	s.cfg.ObjectStore = store
	request := "PUBLIC_PART_REQUEST_123456"
	if _, err = s.putMultipartPartOriginal(context.Background(), p04Owner, u.ID, request, 1, body, hashBytes(body)); !errors.Is(err, cause) {
		t.Fatal("original cause lost", err)
	}
	if obs, e := s.observeMultipartPartOriginal(p04Owner, "cloud", request); e != nil || obs.Outcome != "UNKNOWN" {
		t.Fatal(obs, e)
	}
	key := objectOperationKey(p04Owner, "cloud", request)
	original := s.state.ObjectOperations[key]
	altered := original
	selection := *original.Selection
	selection.TargetSHA256 = hashBytes([]byte("another"))
	altered.Selection = &selection
	s.state.ObjectOperations[key] = altered
	if obs, e := s.observeMultipartPartOriginal(p04Owner, "cloud", request); e != nil || obs.Outcome != "UNKNOWN" || obs.CloudRecord != "" || obs.Selection != nil {
		t.Fatal("mismatched intent was presented as original", obs, e)
	}
	s.state.ObjectOperations[key] = original
	checkProtected := func(service *Service) {
		t.Helper()
		service.mu.Lock()
		protected := service.storageHashUnresolvedLocked(hashBytes(body))
		service.mu.Unlock()
		if !protected {
			t.Fatal("unknown provider hash not protected")
		}
		if e := service.CancelMultipart(p04Owner, u.ID); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("unknown upload canceled", e)
		}
		if _, e := service.CompleteMultipart(context.Background(), p04Owner, u.ID, []int{1}); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("unknown upload completed", e)
		}
		if _, e := service.EraseProductData(context.Background(), p04Owner, "cloud"); e == nil {
			t.Fatal("unknown upload erased")
		}
	}
	checkProtected(s)
	if _, err = s.putMultipartPartOriginal(context.Background(), p04Owner, u.ID, request, 1, body, hashBytes(body)); !errors.Is(err, errObjectOperationRetired) || store.calls.Load() != 1 {
		t.Fatal("original provider reentered", err, store.calls.Load())
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if obs, e := s.observeMultipartPartOriginal(p04Owner, "cloud", request); e != nil || obs.Outcome != "UNKNOWN" {
		t.Fatal("cold unknown lost", obs, e)
	}
	checkProtected(s)
	if _, err = s.putMultipartPartOriginal(context.Background(), p04Owner, u.ID, request, 1, body, hashBytes(body)); !errors.Is(err, errObjectOperationRetired) {
		t.Fatal("cold original reentered", err)
	}
}

func TestP04MultipartPartOriginalCommitUnknownColdReconcile(t *testing.T) {
	s := p04Service(t)
	dir := filepath.Dir(s.cfg.StatePath)
	body := []byte("PUBLIC part")
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	scoped, ok := s.cfg.ObjectStore.(ScopedObjectStore)
	if !ok {
		t.Fatal("scoped store required")
	}
	cause := errors.New("PUBLIC metadata sync failed")
	s.cfg.ObjectStore = &p04MultipartPostPut{ObjectStore: s.cfg.ObjectStore, scoped: scoped, after: func() { s.cfg.stateDirectorySync = func(string) error { return cause } }}
	request := "PUBLIC_PART_REQUEST_789012"
	if _, err = s.putMultipartPartOriginal(context.Background(), p04Owner, u.ID, request, 1, body, hashBytes(body)); !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, cause) {
		t.Fatal("original commit UNKNOWN lost cause", err)
	}
	if obs, e := s.observeMultipartPartOriginal(p04Owner, "cloud", request); e != nil || obs.Outcome != "UNKNOWN" || obs.CloudRecord != "" || obs.Selection != nil {
		t.Fatal(obs, e)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if obs, e := s.observeMultipartPartOriginal(p04Owner, "cloud", request); e != nil || obs.Outcome != "UNKNOWN" {
		t.Fatal("cold unknown lost", obs, e)
	}
	commit, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || commit.Action != "multipart.part" || commit.Outcome != "COMMITTED" {
		t.Fatal(commit, err)
	}
	obs, err := s.observeMultipartPartOriginal(p04Owner, "cloud", request)
	if err != nil || obs.Outcome != "COMMITTED" || obs.Selection == nil || obs.Selection.TargetSHA256 != hashBytes(body) {
		t.Fatal(obs, err)
	}
}

func TestP04MultipartCompletionOriginalFailureNeverReenters(t *testing.T) {
	s := p04Service(t)
	dir := filepath.Dir(s.cfg.StatePath)
	body := []byte("PUBLIC selected")
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, body, hashBytes(body)); err != nil {
		t.Fatal(err)
	}
	cause := errors.New("PUBLIC original scanner rejected")
	s.cfg.Scanner = p04RejectingScanner{cause: cause}
	if _, err = s.completeMultipartOriginal(context.Background(), p04Owner, u.ID, "PUBLIC_COMPLETE_REQUEST_123", []int{1}); !errors.Is(err, cause) {
		t.Fatal("scanner first cause lost", err)
	}
	check := func(service *Service) {
		t.Helper()
		obs, e := service.GetMultipartCompletion(p04Owner, u.ID)
		if e != nil || obs.Outcome != "UNKNOWN" {
			t.Fatal("uncommitted original claimed complete", obs, e)
		}
		if _, e = service.completeMultipartOriginal(context.Background(), p04Owner, u.ID, "PUBLIC_OTHER_REQUEST_12345", []int{1}); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("other completion entered", e)
		}
		if _, e = service.CompleteMultipart(context.Background(), p04Owner, u.ID, []int{1}); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("legacy completion entered", e)
		}
		if e = service.CancelMultipart(p04Owner, u.ID); e == nil {
			t.Fatal("unconfirmed completion canceled")
		}
	}
	check(s)
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	check(s)
}
