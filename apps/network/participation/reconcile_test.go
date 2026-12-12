package participation

import (
	"bytes"
	"context"
	"errors"
	"os"
	"reflect"
	"strings"
	"testing"
)

func TestParticipationReconcileRequiresLiveJournalAndCaller(t *testing.T) {
	for _, mode := range []string{"owner-loss", "persist-error", "cancelled"} {
		t.Run(mode, func(t *testing.T) {
			s, reader, wallet, original := readPublicService(t)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			expected := ErrUnavailable
			switch mode {
			case "owner-loss":
				renameReconcileOwner(t, s)
			case "persist-error":
				s.mu.Lock()
				s.persistErr = errors.New("PUBLIC sticky journal failure")
				s.mu.Unlock()
			case "cancelled":
				cancel()
				expected = context.Canceled
			}
			before := readReconcileJournal(t, s)
			walletCalls, readerCalls := wallet.calls.Load(), reader.calls.Load()
			result, err := s.Reconcile(ctx, original.ID)
			if err == nil || !errors.Is(err, expected) || result.ID != "" || wallet.calls.Load() != walletCalls || reader.calls.Load() != readerCalls {
				t.Fatalf("reconcile escaped boundary: id=%q err=%v Wallet=%d Reader=%d", result.ID, err, wallet.calls.Load()-walletCalls, reader.calls.Load()-readerCalls)
			}
			assertReconcileUnchanged(t, s, original, before)
		})
	}
}

type delayedReconcileWallet struct {
	*readPublicWallet
	beforeReply func()
}

func (w delayedReconcileWallet) Lookup(_ context.Context, id string, binding Binding) (WalletResult, error) {
	w.calls.Add(1)
	w.beforeReply()
	return WalletResult{OperationID: id, Intent: binding, State: "submitted", NativeHash: "0x" + strings.Repeat("c", 64)}, nil
}

type delayedReconcileReader struct {
	*readPublicReader
	beforeReply func()
}

func (r delayedReconcileReader) ReadResult(_ context.Context, _ Intent, hash string) (Observation, error) {
	r.calls.Add(1)
	r.beforeReply()
	return Observation{NativeHash: hash, Status: "committed", Source: "comet-rpc"}, nil
}

func TestParticipationReconcileDiscardsReplyAfterBoundaryLoss(t *testing.T) {
	for _, mode := range []string{"owner-loss", "cancelled", "cancelled-during-chain-read"} {
		t.Run(mode, func(t *testing.T) {
			s, reader, wallet, original := readPublicService(t)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			expected := context.Canceled
			beforeReply := cancel
			if mode == "owner-loss" {
				expected = ErrUnavailable
				beforeReply = func() { renameReconcileOwner(t, s) }
			}
			chainCalls := int32(0)
			if mode == "cancelled-during-chain-read" {
				s.reader = delayedReconcileReader{readPublicReader: reader, beforeReply: cancel}
				beforeReply = func() {}
				chainCalls = 1
			}
			s.wallet = delayedReconcileWallet{readPublicWallet: wallet, beforeReply: beforeReply}
			before := readReconcileJournal(t, s)
			walletCalls, readerCalls := wallet.calls.Load(), reader.calls.Load()
			result, err := s.Reconcile(ctx, original.ID)
			if !errors.Is(err, expected) || result.ID != "" || wallet.calls.Load() != walletCalls+1 || reader.calls.Load() != readerCalls+chainCalls {
				t.Fatalf("late reply escaped boundary: id=%q err=%v Wallet=%d Reader=%d", result.ID, err, wallet.calls.Load()-walletCalls, reader.calls.Load()-readerCalls)
			}
			assertReconcileUnchanged(t, s, original, before)
		})
	}
}

func TestParticipationReconcileReadsSameColdRevokedOriginal(t *testing.T) {
	s, reader, wallet, original := readPublicService(t)
	if err := s.Revoke(); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	cold, err := New(s.path, reader, delayedReconcileWallet{readPublicWallet: wallet, beforeReply: func() {}})
	if err != nil {
		t.Fatal(err)
	}
	defer cold.Close()
	walletCalls, readerCalls := wallet.calls.Load(), reader.calls.Load()
	cold.reader = delayedReconcileReader{readPublicReader: reader, beforeReply: func() {}}

	entry, err := cold.Reconcile(context.Background(), original.ID)
	if err != nil || entry.State != ReportedCommitted || entry.ID != original.ID || entry.Binding != original.Binding ||
		entry.FirstCause != original.FirstCause || entry.PublishAttemptedAt != original.PublishAttemptedAt ||
		entry.WalletResult == nil || entry.WalletResult.OperationID != original.ID || entry.WalletResult.Intent != original.Binding ||
		entry.Observation == nil || entry.Observation.IndependentFinality ||
		wallet.calls.Load() != walletCalls+1 || reader.calls.Load() != readerCalls+1 {
		t.Fatalf("cold reconciliation changed or failed to recover the original: %+v %v", entry, err)
	}
	if err = cold.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(s.path, reader, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	got, found, err := reopened.ReadEntry(context.Background(), original.ID)
	if err != nil || !found || !reflect.DeepEqual(got, entry) {
		t.Fatal("persisted original was not retained on cold read", got, found, err)
	}
}

func TestParticipationReconcileSaveFailureRetainsOriginal(t *testing.T) {
	s, reader, wallet, original := readPublicService(t)
	s.wallet = delayedReconcileWallet{readPublicWallet: wallet, beforeReply: func() {}}
	s.reader = delayedReconcileReader{readPublicReader: reader, beforeReply: func() {}}
	if err := os.Mkdir(s.path+".tmp", 0700); err != nil {
		t.Fatal(err)
	}
	before := readReconcileJournal(t, s)
	result, err := s.Reconcile(context.Background(), original.ID)
	if !errors.Is(err, ErrUnavailable) || result.ID != "" {
		t.Fatal("failed save reported a committed result", result, err)
	}
	assertReconcileUnchanged(t, s, original, before)
	walletCalls := wallet.calls.Load()
	if _, err := s.Reconcile(context.Background(), original.ID); !errors.Is(err, ErrUnavailable) || wallet.calls.Load() != walletCalls {
		t.Fatal("sticky save failure allowed another lookup", err)
	}
}

func renameReconcileOwner(t *testing.T, s *Service) {
	t.Helper()
	if err := os.Rename(s.path+".owner.lock", s.path+".owner.lock.original-held"); err != nil {
		t.Fatal(err)
	}
}

func readReconcileJournal(t *testing.T, s *Service) []byte {
	t.Helper()
	raw, err := os.ReadFile(s.path)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func assertReconcileUnchanged(t *testing.T, s *Service, original Entry, before []byte) {
	t.Helper()
	entry, found := s.Get(original.ID)
	if !found || !reflect.DeepEqual(entry, original) || !bytes.Equal(before, readReconcileJournal(t, s)) {
		t.Fatal("reconcile altered the original UNKNOWN or its journal")
	}
}
