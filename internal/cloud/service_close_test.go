package cloud

import (
	"context"
	"errors"
	"testing"
)

func TestP04ServiceCloseRetainsAdmittedBorrow(t *testing.T) {
	s := p04Service(t)
	release, err := s.beginStateCall()
	if err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); !errors.Is(err, ErrOriginalPrivateHostChildrenRetained) {
		t.Fatalf("close released active borrower: %v", err)
	}
	if _, err := s.Get(p04Owner, "PUBLIC"); !errors.Is(err, ErrOriginalPrivateHostUnavailable) {
		t.Fatalf("retired service admitted a new borrower: %v", err)
	}
	release()
	if err := s.JoinStateCalls(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := s.JoinOwnedWorkers(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatalf("close after physical drain: %v", err)
	}
	if err := s.Close(); err != nil {
		t.Fatalf("repeated close: %v", err)
	}
}

func TestP04ServiceCloseRetainsOwnedAIUntilReturn(t *testing.T) {
	s := p04Service(t)
	ctx, cancel, err := s.beginOwnedAI("PUBLIC")
	if err != nil {
		t.Fatal(err)
	}
	defer cancel()
	if err = s.Close(); !errors.Is(err, ErrOriginalPrivateHostChildrenRetained) {
		t.Fatalf("close released active AI: %v", err)
	}
	if ctx.Err() == nil {
		t.Fatal("close did not request provider cancellation")
	}
	s.finishOwnedAI("PUBLIC")
	if err = s.Close(); err != nil {
		t.Fatalf("close after provider return: %v", err)
	}
}
