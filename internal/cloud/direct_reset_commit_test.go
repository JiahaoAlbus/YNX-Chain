package cloud

import (
	"context"
	"errors"
	"testing"
)

type p04FailVerificationStore struct {
	directTestStore
	err error
}

type p04BlockedVerificationStore struct {
	directTestStore
	entered chan struct{}
	release chan struct{}
}

func (s p04BlockedVerificationStore) VerifyDirect(context.Context, string, string, int64) (DirectUploadVerification, error) {
	close(s.entered)
	<-s.release
	return DirectUploadVerification{}, errors.New("PUBLIC verification failed")
}

func TestP04DirectVerifyFailureDoesNotRestoreCanceledUpload(t *testing.T) {
	s, u := directCommitFixture(t)
	store := p04BlockedVerificationStore{directTestStore: s.cfg.ObjectStore.(directTestStore), entered: make(chan struct{}), release: make(chan struct{})}
	s.cfg.ObjectStore = store
	done := make(chan error, 1)
	go func() { _, err := s.CompleteDirectUpload(context.Background(), p04Owner, u.ID); done <- err }()
	<-store.entered
	if _, err := s.CancelDirectUpload(context.Background(), p04Owner, u.ID); err != nil {
		close(store.release)
		<-done
		t.Fatal(err)
	}
	close(store.release)
	if err := <-done; err == nil {
		t.Fatal("failed verification reported success")
	}
	got, err := s.GetDirectUpload(p04Owner, u.ID)
	if err != nil || got.Status != "canceled" {
		t.Fatalf("canceled original was restored: %+v %v", got, err)
	}
}

func (s p04FailVerificationStore) VerifyDirect(context.Context, string, string, int64) (DirectUploadVerification, error) {
	return DirectUploadVerification{}, s.err
}

func TestP04DirectVerifyResetPreservesFirstCauseAndUnknown(t *testing.T) {
	s, u := directCommitFixture(t)
	providerErr := errors.New("PUBLIC verification failed")
	s.cfg.ObjectStore = p04FailVerificationStore{directTestStore: s.cfg.ObjectStore.(directTestStore), err: providerErr}
	syncErr := errors.New("PUBLIC reset publication failed")
	s.cfg.stateDirectorySync = func(string) error { return syncErr }
	if _, err := s.CompleteDirectUpload(context.Background(), p04Owner, u.ID); !errors.Is(err, providerErr) || !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, syncErr) {
		t.Fatalf("verification and original publication errors: %v", err)
	}
	if _, err := s.GetDirectUpload(p04Owner, u.ID); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("original upload escaped fence: %v", err)
	}
	s.cfg.stateDirectorySync = nil
	got, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || got.Action != "direct.verify.reset" || got.ObjectID != u.ID || got.Outcome != "COMMITTED" {
		t.Fatalf("original reset observation: %+v %v", got, err)
	}
	u, err = s.GetDirectUpload(p04Owner, u.ID)
	if err != nil || u.Status != "awaiting-upload" || u.CommitOutcome != "UNKNOWN" || u.ObjectID != "" {
		t.Fatalf("reset state: %+v %v", u, err)
	}
}
