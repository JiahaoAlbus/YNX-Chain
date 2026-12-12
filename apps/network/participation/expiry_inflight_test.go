package participation

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type expiryInFlightReader struct{ *readPublicReader }

func (r expiryInFlightReader) Current(ctx context.Context, q Request) (Conditions, error) {
	c, err := r.readPublicReader.Current(ctx, q)
	if err != nil {
		return c, err
	}
	expiry, err := time.Parse(time.RFC3339Nano, q.ExpiresAt)
	if err != nil {
		return c, err
	}
	timer := time.NewTimer(time.Until(expiry) + 10*time.Millisecond)
	defer timer.Stop()
	select {
	case <-timer.C:
		return c, nil
	case <-ctx.Done():
		return Conditions{}, ctx.Err()
	}
}

func TestParticipationExpiryDuringOriginalPreflight(t *testing.T) {
	for _, mode := range []string{"review", "submit"} {
		t.Run(mode, func(t *testing.T) {
			n := Network{Genesis: strings.Repeat("a", 64), NetworkID32: strings.Repeat("b", 64), NativeChainID: "6423", CometChainID: "PUBLIC-comet"}
			reader := &readPublicReader{network: n}
			wallet := &readPublicWallet{network: n}
			dir, err := filepath.EvalSymlinks(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			s, err := New(filepath.Join(dir, "journal.json"), reader, wallet)
			if err != nil {
				t.Fatal(err)
			}
			defer s.Close()
			req := Request{RequestID: "PUBLIC-expiry-" + mode, Owner: "0x" + strings.Repeat("4", 40), Action: Delegate, Validator: "PUBLIC-validator", AmountYNXT: "1", FeeCapYNXT: "1", ExpiresAt: time.Now().Add(2 * time.Second).UTC().Format(time.RFC3339Nano)}
			original, err := s.Prepare(context.Background(), req)
			if err != nil {
				t.Fatal(err)
			}
			before, err := os.ReadFile(s.path)
			if err != nil {
				t.Fatal(err)
			}
			walletBefore := wallet.calls.Load()
			s.reader = expiryInFlightReader{reader}
			if mode == "review" {
				review, err := s.Review(context.Background(), original.ID)
				if err != nil || review.ConditionStatus != "EXPIRED" || review.Current != nil {
					t.Fatalf("expired review promoted: %+v %v", review, err)
				}
				if wallet.calls.Load() != walletBefore {
					t.Fatal("review contacted Wallet")
				}
			} else {
				entry, err := s.Submit(context.Background(), original.ID)
				if !errors.Is(err, ErrInvalid) || entry.State != original.State || entry.PublishAttemptedAt != "" {
					t.Fatalf("expired original dispatched: %+v %v", entry, err)
				}
				if wallet.calls.Load() != walletBefore+1 {
					t.Fatal("expected capability read only, no publish")
				}
			}
			after, err := os.ReadFile(s.path)
			if err != nil || !bytes.Equal(before, after) {
				t.Fatal("expired preflight changed original journal")
			}
		})
	}
}

type expiryConcurrentReader struct {
	*readPublicReader
	armed   atomic.Bool
	entered chan struct{}
	release chan struct{}
}

func (r *expiryConcurrentReader) Current(ctx context.Context, q Request) (Conditions, error) {
	c, err := r.readPublicReader.Current(ctx, q)
	if q.RequestID == "PUBLIC-guard-other" {
		c.NextNonce = "3"
	}
	if q.RequestID == "PUBLIC-guard-first" && r.armed.Load() {
		close(r.entered)
		select {
		case <-r.release:
		case <-ctx.Done():
			return Conditions{}, ctx.Err()
		}
	}
	return c, err
}

type expiryPendingWallet struct {
	*readPublicWallet
	pending bool
}

func (w *expiryPendingWallet) Publish(ctx context.Context, id string, intent Intent, binding Binding) (WalletResult, error) {
	if w.pending {
		w.calls.Add(1)
		return WalletResult{OperationID: id, Intent: binding, State: "pending"}, nil
	}
	return w.readPublicWallet.Publish(ctx, id, intent, binding)
}

// Both entries are real prepared fixture records with the same guard but
// different observed nonces. The second operation becomes unresolved while
// the first waits in its original RPC preflight and expires.
func TestParticipationExpiryPreservesConcurrentOriginalUnknown(t *testing.T) {
	for _, state := range []string{Unknown, AwaitingWallet} {
		t.Run(state, func(t *testing.T) {
			n := Network{Genesis: strings.Repeat("a", 64), NetworkID32: strings.Repeat("b", 64), NativeChainID: "6423", CometChainID: "PUBLIC-comet"}
			reader := &expiryConcurrentReader{readPublicReader: &readPublicReader{network: n}, entered: make(chan struct{}), release: make(chan struct{})}
			wallet := &expiryPendingWallet{readPublicWallet: &readPublicWallet{network: n}, pending: state == AwaitingWallet}
			dir, err := filepath.EvalSymlinks(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			s, err := New(filepath.Join(dir, "journal.json"), reader, wallet)
			if err != nil {
				t.Fatal(err)
			}
			defer s.Close()
			firstReq := Request{RequestID: "PUBLIC-guard-first", Owner: "0x" + strings.Repeat("4", 40), Action: Delegate, Validator: "PUBLIC-validator", AmountYNXT: "1", FeeCapYNXT: "1", ExpiresAt: time.Now().Add(2 * time.Second).UTC().Format(time.RFC3339Nano)}
			first, err := s.Prepare(context.Background(), firstReq)
			if err != nil {
				t.Fatal(err)
			}
			otherReq := firstReq
			otherReq.RequestID = "PUBLIC-guard-other"
			otherReq.ExpiresAt = time.Now().Add(3 * time.Minute).UTC().Format(time.RFC3339Nano)
			other, err := s.Prepare(context.Background(), otherReq)
			if err != nil {
				t.Fatal(err)
			}
			if other.ID == first.ID || other.Guard != first.Guard {
				t.Fatal("fixture lacks two exact same-guard originals")
			}
			reader.armed.Store(true)
			type response struct {
				entry Entry
				err   error
			}
			done := make(chan response, 1)
			go func() { entry, e := s.Submit(context.Background(), first.ID); done <- response{entry, e} }()
			select {
			case <-reader.entered:
			case <-time.After(3 * time.Second):
				t.Fatal("original preflight not entered")
			}
			original, err := s.Submit(context.Background(), other.ID)
			if !errors.Is(err, ErrUnknown) || original.ID != other.ID || original.State != state || original.PublishAttemptedAt == "" {
				close(reader.release)
				t.Fatalf("unresolved original not retained: %+v %v", original, err)
			}
			before, err := os.ReadFile(s.path)
			if err != nil {
				close(reader.release)
				t.Fatal(err)
			}
			expires, err := time.Parse(time.RFC3339Nano, firstReq.ExpiresAt)
			if err != nil {
				close(reader.release)
				t.Fatal(err)
			}
			if delay := time.Until(expires) + 10*time.Millisecond; delay > 0 {
				time.Sleep(delay)
			}
			calls := wallet.calls.Load()
			close(reader.release)
			select {
			case got := <-done:
				if !errors.Is(got.err, ErrUnknown) || got.entry.ID != other.ID || got.entry.State != state || got.entry.PublishAttemptedAt != original.PublishAttemptedAt {
					t.Fatalf("lost unresolved original: %+v %v", got.entry, got.err)
				}
			case <-time.After(3 * time.Second):
				t.Fatal("first preflight did not return")
			}
			after, err := os.ReadFile(s.path)
			if err != nil || !bytes.Equal(before, after) || wallet.calls.Load() != calls {
				t.Fatal("original journal changed or extra Wallet call")
			}
		})
	}
}
