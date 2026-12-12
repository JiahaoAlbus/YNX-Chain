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

type prepareCancelledReader struct {
	*readPublicReader
	cancel context.CancelFunc
}

func (r prepareCancelledReader) Current(ctx context.Context, q Request) (Conditions, error) {
	c, e := r.readPublicReader.Current(ctx, q)
	r.cancel()
	return c, e
}

type prepareCancelledWallet struct {
	*readPublicWallet
	cancel context.CancelFunc
}

func (w prepareCancelledWallet) Capabilities(ctx context.Context) (WalletCapabilities, error) {
	c, e := w.readPublicWallet.Capabilities(ctx)
	w.cancel()
	return c, e
}
func TestPrepareCancellationNeverRecordsLatePreflight(t *testing.T) {
	for _, stage := range []string{"reader", "wallet"} {
		t.Run(stage, func(t *testing.T) {
			n := Network{Genesis: strings.Repeat("a", 64), NetworkID32: strings.Repeat("b", 64), NativeChainID: "6423", CometChainID: "PUBLIC-comet"}
			reader := &readPublicReader{network: n}
			wallet := &readPublicWallet{network: n}
			dir, e := filepath.EvalSymlinks(t.TempDir())
			if e != nil {
				t.Fatal(e)
			}
			s, e := New(filepath.Join(dir, "journal.json"), reader, wallet)
			if e != nil {
				t.Fatal(e)
			}
			defer s.Close()
			before, e := os.ReadFile(s.path)
			if e != nil {
				t.Fatal(e)
			}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			if stage == "reader" {
				s.reader = prepareCancelledReader{reader, cancel}
			} else {
				s.wallet = prepareCancelledWallet{wallet, cancel}
			}
			q := Request{RequestID: "PUBLIC-prepare-" + stage, Owner: "0x" + strings.Repeat("4", 40), Action: Delegate, Validator: "PUBLIC-validator", AmountYNXT: "1", FeeCapYNXT: "1", ExpiresAt: time.Now().Add(3 * time.Minute).UTC().Format(time.RFC3339Nano)}
			got, err := s.Prepare(ctx, q)
			if !errors.Is(err, context.Canceled) || got.ID != "" {
				t.Fatalf("late cancellation created original: %+v %v", got, err)
			}
			after, e := os.ReadFile(s.path)
			if e != nil || !bytes.Equal(before, after) {
				t.Fatal("cancelled preflight changed journal")
			}
			if len(s.List()) != 0 {
				t.Fatal("cancelled preflight retained a new entry")
			}
			if stage == "reader" && wallet.calls.Load() != 0 {
				t.Fatal("late reader response contacted Wallet")
			}
			if stage == "wallet" && wallet.calls.Load() != 1 {
				t.Fatal("unexpected Wallet call")
			}
		})
	}
}

// Same semantic request under a new local correlation must never replace or
// replay the existing UNKNOWN after its preflight is cancelled.
func TestPrepareCancelledAliasPreservesOriginalUnknown(t *testing.T) {
	s, reader, wallet, original := readPublicService(t)
	before, err := os.ReadFile(s.path)
	if err != nil {
		t.Fatal(err)
	}
	oldCalls := wallet.calls.Load()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	s.reader = prepareCancelledReader{reader, cancel}
	q := original.Intent.Request
	q.RequestID = "PUBLIC-cancelled-alias"
	got, err := s.Prepare(ctx, q)
	if !errors.Is(err, context.Canceled) || got.ID != "" {
		t.Fatalf("cancelled alias returned or created entry: %+v %v", got, err)
	}
	after, err := os.ReadFile(s.path)
	if err != nil || !bytes.Equal(before, after) || wallet.calls.Load() != oldCalls {
		t.Fatal("cancelled alias changed journal or contacted Wallet")
	}
	retained, ok := s.Get(original.ID)
	if !ok || retained.State != Unknown || retained.PublishAttemptedAt != original.PublishAttemptedAt || retained.FirstCause != original.FirstCause {
		t.Fatal("original UNKNOWN changed")
	}
}

type prepareBlockingWallet struct {
	*readPublicWallet
	service *Service
	entered chan struct{}
	held    *atomic.Bool
}

func (w prepareBlockingWallet) Capabilities(ctx context.Context) (WalletCapabilities, error) {
	c, e := w.readPublicWallet.Capabilities(ctx)
	w.service.mu.Lock()
	if err := ctx.Err(); err != nil {
		w.service.mu.Unlock()
		return c, err
	}
	w.held.Store(true)
	close(w.entered)
	return c, e
}
func TestPrepareCancellationDuringFinalLock(t *testing.T) {
	n := Network{Genesis: strings.Repeat("a", 64), NetworkID32: strings.Repeat("b", 64), NativeChainID: "6423", CometChainID: "PUBLIC-comet"}
	reader := &readPublicReader{network: n}
	wallet := &readPublicWallet{network: n}
	dir, e := filepath.EvalSymlinks(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	s, e := New(filepath.Join(dir, "journal.json"), reader, wallet)
	if e != nil {
		t.Fatal(e)
	}
	var held atomic.Bool
	var cancel context.CancelFunc
	finished := make(chan struct{})
	started := false
	defer func() {
		if cancel != nil {
			cancel()
		}
		if !started {
			_ = s.Close()
			return
		}
		until := time.NewTimer(3 * time.Second)
		defer until.Stop()
		for {
			if held.CompareAndSwap(true, false) {
				s.mu.Unlock()
			}
			select {
			case <-finished:
				_ = s.Close()
				return
			case <-until.C:
				return
			case <-time.After(time.Millisecond):
			}
		}
	}()
	before, e := os.ReadFile(s.path)
	if e != nil {
		t.Fatal(e)
	}
	var ctx context.Context
	ctx, cancel = context.WithCancel(context.Background())
	entered := make(chan struct{})
	s.wallet = prepareBlockingWallet{wallet, s, entered, &held}
	q := Request{RequestID: "PUBLIC-prepare-lock", Owner: "0x" + strings.Repeat("4", 40), Action: Delegate, Validator: "PUBLIC-validator", AmountYNXT: "1", FeeCapYNXT: "1", ExpiresAt: time.Now().Add(3 * time.Minute).UTC().Format(time.RFC3339Nano)}
	type response struct {
		entry Entry
		err   error
	}
	done := make(chan response, 1)
	started = true
	go func() { defer close(finished); entry, err := s.Prepare(ctx, q); done <- response{entry, err} }()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("preflight did not hold original lock")
	}
	cancel()
	if !held.CompareAndSwap(true, false) {
		t.Fatal("test did not hold original lock")
	}
	s.mu.Unlock()
	select {
	case got := <-done:
		if !errors.Is(got.err, context.Canceled) || got.entry.ID != "" {
			t.Fatalf("lock cancellation created original: %+v %v", got.entry, got.err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("prepare did not complete")
	}
	after, e := os.ReadFile(s.path)
	if e != nil || !bytes.Equal(before, after) || len(s.List()) != 0 {
		t.Fatal("lock cancellation changed journal")
	}
}

func TestPrepareExpiryDuringReadPreservesOriginals(t *testing.T) {
	for _, mode := range []string{"new", "prepared-alias", "unknown-alias", "unknown-request"} {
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
			q := Request{RequestID: "PUBLIC-expire-prepare", Owner: "0x" + strings.Repeat("4", 40), Action: Delegate, Validator: "PUBLIC-validator", AmountYNXT: "1", FeeCapYNXT: "1", ExpiresAt: time.Now().Add(3 * time.Minute).UTC().Format(time.RFC3339Nano)}
			var old Entry
			if mode != "new" {
				old, err = s.Prepare(context.Background(), q)
				if err != nil {
					t.Fatal(err)
				}
			}
			if strings.HasPrefix(mode, "unknown") {
				old, err = s.Submit(context.Background(), old.ID)
				if !errors.Is(err, ErrUnknown) || old.State != Unknown {
					t.Fatalf("original was not unknown: %+v %v", old, err)
				}
			}
			if mode == "prepared-alias" || mode == "unknown-alias" {
				q.RequestID = "PUBLIC-expire-alias"
			}
			q.ExpiresAt = time.Now().Add(2 * time.Second).UTC().Format(time.RFC3339Nano)
			before, err := os.ReadFile(s.path)
			if err != nil {
				t.Fatal(err)
			}
			calls := wallet.calls.Load()
			s.reader = expiryInFlightReader{reader}
			got, err := s.Prepare(context.Background(), q)
			if strings.HasPrefix(mode, "unknown") {
				if !errors.Is(err, ErrUnknown) || got.ID != old.ID || got.PublishAttemptedAt != old.PublishAttemptedAt || got.FirstCause != old.FirstCause {
					t.Fatalf("lost original UNKNOWN: %+v %v", got, err)
				}
			} else if !errors.Is(err, ErrInvalid) || got.ID != "" {
				t.Fatalf("expired prepare created record: %+v %v", got, err)
			}
			after, err := os.ReadFile(s.path)
			if err != nil || !bytes.Equal(before, after) {
				t.Fatal("expired request changed original journal")
			}
			if wallet.calls.Load() != calls+1 {
				t.Fatal("unexpected Wallet call")
			}
		})
	}
}
