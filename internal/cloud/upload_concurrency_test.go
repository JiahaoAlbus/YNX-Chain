package cloud

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

type p04BlockedDirectDelete struct {
	directTestStore
	entered chan struct{}
	release chan struct{}
}

func (s p04BlockedDirectDelete) Delete(ctx context.Context, ref, hash string) error {
	close(s.entered)
	<-s.release
	return s.directTestStore.Delete(ctx, ref, hash)
}

func TestP04DirectCancelDoesNotRaceCompletion(t *testing.T) {
	s, u := directCommitFixture(t)
	t.Cleanup(func() { _ = s.Close() })
	store := p04BlockedDirectDelete{directTestStore: s.cfg.ObjectStore.(directTestStore), entered: make(chan struct{}), release: make(chan struct{})}
	s.cfg.ObjectStore = store
	done := make(chan error, 1)
	go func() { _, err := s.CancelDirectUpload(context.Background(), p04Owner, u.ID); done <- err }()
	<-store.entered
	_, completeErr := s.CompleteDirectUpload(context.Background(), p04Owner, u.ID)
	close(store.release)
	cancelErr := <-done
	if !errors.Is(completeErr, ErrInvalid) || cancelErr != nil {
		t.Fatalf("completion during original cancellation: complete=%v cancel=%v", completeErr, cancelErr)
	}
	got, err := s.GetDirectUpload(p04Owner, u.ID)
	if err != nil || got.Status != "canceled" || got.ObjectID != "" || got.CommitOutcome != "UNKNOWN" {
		t.Fatalf("cancellation observation: %+v %v", got, err)
	}
}

type p04UncertainDirectDelete struct {
	directTestStore
	calls *int
}

func (s p04UncertainDirectDelete) Delete(context.Context, string, string) error {
	*s.calls++
	return errors.New("PUBLIC provider outcome unknown")
}

func TestP04DirectCancelUnknownIsNotReplayedAfterRestart(t *testing.T) {
	s, u := directCommitFixture(t)
	calls := 0
	store := p04UncertainDirectDelete{directTestStore: s.cfg.ObjectStore.(directTestStore), calls: &calls}
	s.cfg.ObjectStore = store
	if _, err := s.CancelDirectUpload(context.Background(), p04Owner, u.ID); err == nil || calls != 1 {
		t.Fatalf("provider outcome: %v calls=%d", err, calls)
	}
	cfg := s.cfg
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	got, err := s.GetDirectUpload(p04Owner, u.ID)
	if err != nil || got.Status != "cancel-pending-provider-delete" || got.CommitOutcome != "UNKNOWN" || got.ObjectID != "" {
		t.Fatalf("cold observation: %+v %v", got, err)
	}
	if _, err := s.CancelDirectUpload(context.Background(), p04Owner, u.ID); !errors.Is(err, ErrInvalid) || calls != 1 {
		t.Fatalf("unknown deletion replay: %v calls=%d", err, calls)
	}
	if _, err := s.CompleteDirectUpload(context.Background(), p04Owner, u.ID); !errors.Is(err, ErrInvalid) {
		t.Fatalf("unknown deletion completed: %v", err)
	}
	if _, err := s.EraseProductData(context.Background(), p04Owner, "cloud"); err == nil || calls != 1 {
		t.Fatalf("unknown deletion erased or replayed: %v calls=%d", err, calls)
	}
}

func TestP04DirectCancelPrepareUnknownNeverEntersProvider(t *testing.T) {
	s, u := directCommitFixture(t)
	t.Cleanup(func() { _ = s.Close() })
	calls := 0
	s.cfg.ObjectStore = p04UncertainDirectDelete{directTestStore: s.cfg.ObjectStore.(directTestStore), calls: &calls}
	failure := errors.New("PUBLIC prepare directory sync failed")
	s.cfg.stateDirectorySync = func(string) error { return failure }
	_, err := s.CancelDirectUpload(context.Background(), p04Owner, u.ID)
	if !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, failure) || calls != 0 {
		t.Fatalf("prepare failure: %v calls=%d", err, calls)
	}
	if _, err := s.GetDirectUpload(p04Owner, u.ID); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("prepare UNKNOWN escaped fence: %v", err)
	}
}

type p04BlockedMultipartRead struct {
	LocalObjectStore
	entered chan struct{}
	release chan struct{}
}

func (s p04BlockedMultipartRead) Get(ctx context.Context, ref, hash string) ([]byte, error) {
	close(s.entered)
	<-s.release
	return s.LocalObjectStore.Get(ctx, ref, hash)
}

func TestP04MultipartCancelCannotOvertakeCompletion(t *testing.T) {
	dir := t.TempDir()
	store := p04BlockedMultipartRead{LocalObjectStore: LocalObjectStore{Root: filepath.Join(dir, "objects")}, entered: make(chan struct{}), release: make(chan struct{})}
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: store.Root, ObjectStore: store})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	body := []byte("PUBLIC multipart")
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "public"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, body, hashBytes(body)); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { _, err := s.CompleteMultipart(context.Background(), p04Owner, u.ID, []int{1}); done <- err }()
	<-store.entered
	raw, readErr := os.ReadFile(s.cfg.StatePath)
	var persisted persistentState
	decodeErr := json.Unmarshal(raw, &persisted)
	status := persisted.MultipartUploads[u.ID].Status
	cancelErr := s.CancelMultipart(p04Owner, u.ID)
	_, eraseErr := s.EraseProductData(context.Background(), p04Owner, "cloud")
	close(store.release)
	completeErr := <-done
	if readErr != nil || decodeErr != nil || status != "completing" || !errors.Is(cancelErr, ErrInvalid) || eraseErr == nil || completeErr != nil {
		t.Fatalf("completion claim=%q read=%v decode=%v cancel=%v erase=%v complete=%v", status, readErr, decodeErr, cancelErr, eraseErr, completeErr)
	}
}

func TestP04MultipartReturnedPartsDoNotAliasState(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	body := []byte("PUBLIC")
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "public"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	u.Parts[1] = MultipartPart{Number: 1, Hash: "PUBLIC forged"}
	got, err := s.GetMultipart(p04Owner, u.ID)
	if err != nil || len(got.Parts) != 0 {
		t.Fatalf("initiation view changed held state: %+v %v", got.Parts, err)
	}
	got.Parts[2] = MultipartPart{Number: 2, Hash: "PUBLIC forged"}
	again, err := s.GetMultipart(p04Owner, u.ID)
	if err != nil || len(again.Parts) != 0 {
		t.Fatalf("read view changed held state: %+v %v", again.Parts, err)
	}
}

type p04ColdMultipartStore struct{ LocalObjectStore }

func (s p04ColdMultipartStore) Get(context.Context, string, string) ([]byte, error) {
	fmt.Println("PUBLIC_MULTIPART_ENTERED")
	_, _ = io.Copy(io.Discard, os.Stdin)
	return nil, errors.New("PUBLIC interrupted")
}

func TestP04MultipartCompletionKillKeepsOriginalUnknown(t *testing.T) {
	if os.Getenv("P04_MULTIPART_CHILD") == "1" {
		dir := os.Getenv("P04_MULTIPART_DIR")
		store := p04ColdMultipartStore{LocalObjectStore{Root: filepath.Join(dir, "objects")}}
		s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: store.Root, ObjectStore: store})
		if err != nil {
			os.Exit(21)
		}
		body := []byte("PUBLIC")
		u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "public"}, int64(len(body)), hashBytes(body))
		if err != nil {
			os.Exit(22)
		}
		if _, err = s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, body, hashBytes(body)); err != nil {
			os.Exit(23)
		}
		fmt.Println("PUBLIC_MULTIPART_ID " + u.ID)
		_, _ = s.CompleteMultipart(context.Background(), p04Owner, u.ID, []int{1})
		os.Exit(24)
	}
	dir := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(exe, "-test.run=^TestP04MultipartCompletionKillKeepsOriginalUnknown$")
	cmd.Env = []string{"P04_MULTIPART_CHILD=1", "P04_MULTIPART_DIR=" + dir}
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
	reader := bufio.NewReader(out)
	line, err := reader.ReadString('\n')
	if err != nil || !strings.HasPrefix(line, "PUBLIC_MULTIPART_ID ") {
		t.Fatalf("original ID: %q %v", line, err)
	}
	id := strings.TrimSpace(strings.TrimPrefix(line, "PUBLIC_MULTIPART_ID "))
	line, err = reader.ReadString('\n')
	if err != nil || line != "PUBLIC_MULTIPART_ENTERED\n" {
		t.Fatalf("provider entry: %q %v", line, err)
	}
	if err = cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = cmd.Wait()
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	u, err := s.GetMultipart(p04Owner, id)
	if err != nil || u.Status != "completing" {
		t.Fatalf("cold original: %+v %v", u, err)
	}
	observation, err := s.GetMultipartCompletion(p04Owner, id)
	if err != nil || observation.Outcome != "UNKNOWN" || observation.ObjectID != "" {
		t.Fatalf("unbound original: %+v %v", observation, err)
	}
	if _, err := s.CompleteMultipart(context.Background(), p04Owner, id, []int{1}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("unknown completion replay: %v", err)
	}
	if err := s.CancelMultipart(p04Owner, id); !errors.Is(err, ErrInvalid) {
		t.Fatalf("unknown completion canceled: %v", err)
	}
}
