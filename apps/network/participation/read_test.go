package participation

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// Explicit PUBLIC in-process boundaries: no custody, signing, Main approval,
// Source resource or effect. The drop is a real call/UNKNOWN journal transition.
type readPublicReader struct {
	network Network
	calls   atomic.Int32
}

func (r *readPublicReader) Current(_ context.Context, q Request) (Conditions, error) {
	r.calls.Add(1)
	return Conditions{Network: r.network, Owner: q.Owner, Action: q.Action, NativeAvailable: true, PolicyRevision: "1", NextNonce: "2", ObservedHeight: "20", FeeYNXT: "1", Validator: q.Validator, ObjectVersion: "1", AvailableYNXT: "100", UnbondingSeconds: "604800", ObservedAt: timestamp()}, nil
}
func (r *readPublicReader) ReadResult(context.Context, Intent, string) (Observation, error) {
	r.calls.Add(1)
	return Observation{}, ErrUnsupported
}

type readPublicWallet struct {
	network Network
	calls   atomic.Int32
}

func (w *readPublicWallet) Capabilities(context.Context) (WalletCapabilities, error) {
	w.calls.Add(1)
	return WalletCapabilities{Publisher: "PUBLIC-owner-read-control", Network: w.network, Suite: "YNX-BATCH/v0.1", Actions: []string{"stake_delegate"}, PublishOriginalNativeAction: true, LookupOriginalOperation: true}, nil
}
func (w *readPublicWallet) Publish(context.Context, string, Intent, Binding) (WalletResult, error) {
	w.calls.Add(1)
	return WalletResult{}, errors.New("PUBLIC original response lost; no effect")
}
func (w *readPublicWallet) Lookup(context.Context, string, Binding) (WalletResult, error) {
	w.calls.Add(1)
	return WalletResult{}, ErrUnknown
}
func readPublicService(t *testing.T) (*Service, *readPublicReader, *readPublicWallet, Entry) {
	t.Helper()
	n := Network{Genesis: strings.Repeat("a", 64), NetworkID32: strings.Repeat("b", 64), NativeChainID: "6423", CometChainID: "PUBLIC-comet"}
	reader, wallet := &readPublicReader{network: n}, &readPublicWallet{network: n}
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s, err := New(filepath.Join(dir, "participation.json"), reader, wallet)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close(); _ = s.lock.Close() }) // close only this PUBLIC fixture's exact held lock on injected faults
	q := Request{RequestID: "PUBLIC-original-request", Owner: "0x" + strings.Repeat("4", 40), Action: Delegate, Validator: "PUBLIC-validator", AmountYNXT: "1", FeeCapYNXT: "1", ExpiresAt: time.Now().Add(3 * time.Minute).UTC().Format(time.RFC3339Nano)}
	entry, err := s.Prepare(context.Background(), q)
	if err != nil {
		t.Fatal(err)
	}
	entry, err = s.Submit(context.Background(), entry.ID)
	if !errors.Is(err, ErrUnknown) || entry.State != Unknown || entry.PublishAttemptedAt == "" {
		t.Fatal("no actual original UNKNOWN", entry, err)
	}
	return s, reader, wallet, entry
}

func TestParticipationReadEntryOwnerContextAndLookupBoundary(t *testing.T) {
	for _, mode := range []string{"live", "closed", "persist-error", "owner-loss"} {
		t.Run(mode, func(t *testing.T) {
			s, reader, wallet, original := readPublicService(t)
			switch mode {
			case "closed":
				if err := s.Close(); err != nil {
					t.Fatal(err)
				}
			case "persist-error":
				s.mu.Lock()
				s.persistErr = errors.New("PUBLIC injected persistence failure")
				s.mu.Unlock()
			case "owner-loss":
				if err := os.Rename(s.path+".owner.lock", s.path+".owner.lock.original-held"); err != nil {
					t.Fatal(err)
				}
			}
			before, _ := os.ReadFile(s.path)
			rc, wc := reader.calls.Load(), wallet.calls.Load()
			entry, found, err := s.ReadEntry(context.Background(), original.ID)
			if mode == "live" {
				if err != nil || !found || !reflect.DeepEqual(entry, original) {
					t.Fatal(entry, found, err)
				}
			} else if !errors.Is(err, ErrUnavailable) || found || entry.ID != "" {
				t.Fatal("invalid owner leaked successful old entry", entry, found, err)
			}
			after, _ := os.ReadFile(s.path)
			retained, _ := s.Get(original.ID)
			if !bytes.Equal(before, after) || reader.calls.Load() != rc || wallet.calls.Load() != wc || retained.State != Unknown || retained.ID != original.ID || retained.PublishAttemptedAt != original.PublishAttemptedAt {
				t.Fatal("read lost/replayed UNKNOWN", retained)
			}
			if mode == "live" {
				if entry, found, err = s.ReadEntry(context.Background(), "PUBLIC-absent"); err != nil || found || entry.ID != "" {
					t.Fatal(entry, found, err)
				}
				for _, id := range []string{"", "/private/path", strings.Repeat("x", 129)} {
					if _, _, err = s.ReadEntry(context.Background(), id); !errors.Is(err, ErrInvalid) {
						t.Fatal(id, err)
					}
				}
				if _, _, err = s.ReadEntry(nil, original.ID); !errors.Is(err, ErrInvalid) {
					t.Fatal(err)
				}
				ctx, cancel := context.WithCancel(context.Background())
				cancel()
				if _, _, err = s.ReadEntry(ctx, original.ID); !errors.Is(err, context.Canceled) {
					t.Fatal("cancelled read succeeded", err)
				}
			}
		})
	}
	var absent *Service
	if _, _, err := absent.ReadEntry(context.Background(), "PUBLIC-id"); !errors.Is(err, ErrUnavailable) {
		t.Fatal(err)
	}
}

func TestParticipationReadEntryColdUnknownWithoutWalletAndDetachedCopy(t *testing.T) {
	s, reader, wallet, original := readPublicService(t)
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	cold, err := New(s.path, reader, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer cold.Close()
	before, _ := os.ReadFile(s.path)
	rc, wc := reader.calls.Load(), wallet.calls.Load()
	entry, found, err := cold.ReadEntry(context.Background(), original.ID)
	if err != nil || !found || !reflect.DeepEqual(entry, original) {
		t.Fatal("cold replaced unknown/id/firstcause", entry, err)
	}
	entry.Intent.CanonicalPayload[0] ^= 1
	entry.FirstCause = "caller mutated"
	again, _, err := cold.ReadEntry(context.Background(), original.ID)
	if err != nil || !reflect.DeepEqual(again, original) {
		t.Fatal("caller mutated retained UNKNOWN", again, err)
	}
	readAfter, _ := os.ReadFile(s.path)
	if !bytes.Equal(before, readAfter) {
		t.Fatal("local read wrote original journal")
	}
	if err = cold.Revoke(); err != nil {
		t.Fatal(err)
	}
	// Explicit revoke does not hide or change an already UNKNOWN original.
	before, _ = os.ReadFile(s.path)
	afterRevoke, _, err := cold.ReadEntry(context.Background(), original.ID)
	after, _ := os.ReadFile(s.path)
	if err != nil || !reflect.DeepEqual(afterRevoke, original) || !bytes.Equal(before, after) || reader.calls.Load() != rc || wallet.calls.Load() != wc {
		t.Fatal("read restored authorization or queried/replayed Wallet", afterRevoke, err)
	}
}
