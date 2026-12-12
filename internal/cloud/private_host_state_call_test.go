package cloud

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"
)

type publicHeldScanner struct {
	started chan struct{}
	release chan struct{}
	once    sync.Once
}

type publicHeldReadStore struct {
	LocalObjectStore
	started chan struct{}
	release chan struct{}
	once    sync.Once
}

func (s *publicHeldReadStore) Get(ctx context.Context, ref, hash string) ([]byte, error) {
	s.once.Do(func() { close(s.started) })
	<-s.release
	return s.LocalObjectStore.Get(ctx, ref, hash)
}

func TestP04PrivateHostDrainsBorrowedReadWithoutBlockingRetire(t *testing.T) {
	cfg := p04PrivateHostConfig(t)
	store := &publicHeldReadStore{LocalObjectStore: LocalObjectStore{Root: cfg.Cloud.ObjectDir}, started: make(chan struct{}), release: make(chan struct{})}
	var release sync.Once
	t.Cleanup(func() { release.Do(func() { close(store.release) }) })
	cfg.Cloud.ObjectStore = store
	h, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	service, err := h.Service()
	if err != nil {
		t.Fatal(err)
	}
	obj, err := service.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.txt", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	result := make(chan error, 1)
	go func() { _, _, e := service.GetObjectVersion(context.Background(), p04Owner, obj.ID, 1); result <- e }()
	select {
	case <-store.started:
	case <-time.After(2 * time.Second):
		t.Fatal("read not entered")
	}
	retired := make(chan struct{})
	go func() { h.Retire(); close(retired) }()
	select {
	case <-retired:
	case <-time.After(2 * time.Second):
		t.Fatal("retire waited on borrowed state lock")
	}
	if _, err = service.Get(p04Owner, obj.ID); !errors.Is(err, ErrOriginalPrivateHostUnavailable) {
		t.Fatalf("retired read admitted: %v", err)
	}
	used, limit := service.Quota(p04Owner, "cloud")
	if used != -1 || limit != -1 {
		t.Fatal("retired quota returned plausible values")
	}
	w := httptest.NewRecorder()
	NewServer(service).quota(w, httptest.NewRequest(http.MethodGet, "/api/v1/quota", nil), Session{Account: p04Owner, Product: "cloud", Scopes: []string{"files.read"}})
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("retired quota HTTP status: %d", w.Code)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if err = h.Join(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("join skipped borrowed read: %v", err)
	}
	if err = h.Close(); !errors.Is(err, ErrOriginalPrivateHostChildrenRetained) {
		t.Fatalf("close skipped borrowed read: %v", err)
	}
	release.Do(func() { close(store.release) })
	if err = <-result; err != nil {
		t.Fatal(err)
	}
	ctx2, cancel2 := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel2()
	if err = h.Join(ctx2); err != nil {
		t.Fatal(err)
	}
	if err = h.Close(); !errors.Is(err, ErrOriginalPrivateHostChildrenRetained) {
		t.Fatalf("first close result lost: %v", err)
	}
}

func (s *publicHeldScanner) Scan(context.Context, string, string, []byte) error {
	s.once.Do(func() { close(s.started) })
	<-s.release
	return nil
}

func TestP04PrivateHostDrainsBorrowedCreate(t *testing.T) {
	scanner := &publicHeldScanner{started: make(chan struct{}), release: make(chan struct{})}
	var release sync.Once
	t.Cleanup(func() { release.Do(func() { close(scanner.release) }) })
	cfg := p04PrivateHostConfig(t)
	cfg.Cloud.Scanner = scanner
	h, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	service, err := h.Service()
	if err != nil {
		t.Fatal(err)
	}
	result := make(chan error, 1)
	go func() {
		_, e := service.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.txt", Content: []byte("PUBLIC")})
		result <- e
	}()
	select {
	case <-scanner.started:
	case <-time.After(2 * time.Second):
		t.Fatal("scanner not entered")
	}
	h.Retire()
	if _, err = service.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFolder, Name: "PUBLIC"}); !errors.Is(err, ErrOriginalPrivateHostUnavailable) {
		t.Fatalf("retired borrowed call admitted: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if err = h.Join(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("join did not wait for borrowed call: %v", err)
	}
	if err = h.Close(); !errors.Is(err, ErrOriginalPrivateHostChildrenRetained) {
		t.Fatalf("close did not retain original: %v", err)
	}
	release.Do(func() { close(scanner.release) })
	if err = <-result; err != nil {
		t.Fatalf("original admitted call did not finish: %v", err)
	}
	ctx2, cancel2 := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel2()
	if err = h.Join(ctx2); err != nil {
		t.Fatal(err)
	}
	if err = h.Close(); !errors.Is(err, ErrOriginalPrivateHostChildrenRetained) {
		t.Fatalf("first close result lost: %v", err)
	}
}

func TestP04PrivateHostDrainsBorrowedDirectProvider(t *testing.T) {
	s, p, req, body := directOnceFixture(t)
	p.started = make(chan struct{})
	p.release = make(chan struct{})
	var release sync.Once
	t.Cleanup(func() { release.Do(func() { close(p.release) }) })
	result := make(chan error, 1)
	go func() {
		_, _, e := s.initiateDirectUploadOnce(context.Background(), p04Owner, directRequest, req, int64(len(body)), hashBytes(body))
		result <- e
	}()
	select {
	case <-p.started:
	case <-time.After(2 * time.Second):
		t.Fatal("provider not entered")
	}
	s.RetireStateCalls()
	if _, _, err := s.InitiateDirectUploadOnce(context.Background(), p04Owner, "PUBLIC_OTHER_REQUEST_000001", req, int64(len(body)), hashBytes(body)); !errors.Is(err, ErrOriginalPrivateHostUnavailable) {
		t.Fatalf("retired admission: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if err := s.JoinStateCalls(ctx); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("provider not held: %v", err)
	}
	release.Do(func() { close(p.release) })
	if err := <-result; err != nil {
		t.Fatal(err)
	}
	ctx2, cancel2 := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel2()
	if err := s.JoinStateCalls(ctx2); err != nil {
		t.Fatal(err)
	}
	if p.count() != 1 {
		t.Fatal("provider was entered more than once")
	}
}
