package dex

import (
	"bytes"
	"math"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestNativeFeeDoesNotOverflowAndRejectsNegativeInput(t *testing.T) {
	pool := nativePool{Asset0: "YNXT", Asset1: "test-asset", FeeBps: 100}
	value := nativeEvent{Type: "dex_swap_exact_input", Asset0: pool.Asset0, Asset1: pool.Asset1, Amount0: math.MaxInt64, Amount1: 1}
	event, ok := nativeIndexedEvent(value, pool, 1)
	if !ok || event.Fee0 != "92233720368547759" || event.Amount1 != "-1" {
		t.Fatalf("incorrect large swap fee: %#v ok=%v", event, ok)
	}
	value.Amount0 = -1
	if _, ok := nativeIndexedEvent(value, pool, 1); ok {
		t.Fatal("accepted negative native swap input")
	}
}

func TestNativeLegacyRoundedFeeIsPreservedAndRejected(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	store, err := OpenStore(path, testSecret)
	if err != nil {
		t.Fatal(err)
	}
	pool := nativePool{ID: "dex_test", Asset0: "YNXT", Asset1: "test-asset", FeeBps: 30}
	value := nativeEvent{ID: "native-event-00000001", Type: "dex_swap_exact_input", Asset0: pool.Asset0, Asset1: pool.Asset1, Amount0: 333, Amount1: 2, Signer: "ynx1abcdefghijklmnopqrstuv", BlockHeight: 10, BlockHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", TxHash: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", OccurredAt: time.Now().UTC()}
	event, ok := nativeIndexedEvent(value, pool, 1)
	if !ok {
		t.Fatal("native fixture invalid")
	}
	if err := event.Validate(); err != nil {
		t.Fatalf("invalid native test event: %v", err)
	}
	event.Fee0 = "0" // Old floor rounding; the chain reduction is one unit.
	if _, err := store.Append(event); err == nil {
		t.Fatal("legacy fee accepted for new write")
	}
	if err := store.persist(storePayload{SchemaVersion: 1, Sequence: 1, Events: []Event{event}}); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := OpenStore(path, testSecret); err == nil {
		t.Fatal("legacy fee accepted on restart")
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("legacy original changed")
	}
}

func TestNativeFeeMatchesChainEffectiveInputRounding(t *testing.T) {
	pool := nativePool{Asset0: "YNXT", Asset1: "test-asset", FeeBps: 30}
	for _, tc := range []struct {
		amount int64
		fee    string
	}{{1, "1"}, {333, "1"}, {10000, "30"}, {10001, "31"}} {
		value := nativeEvent{Type: "dex_swap_exact_input", Asset0: pool.Asset0, Asset1: pool.Asset1, Amount0: tc.amount, Amount1: 1}
		event, ok := nativeIndexedEvent(value, pool, 1)
		if !ok || event.Fee0 != tc.fee {
			t.Fatalf("amount %d: %#v ok=%v", tc.amount, event, ok)
		}
		value.Asset0, value.Asset1 = pool.Asset1, pool.Asset0
		event, ok = nativeIndexedEvent(value, pool, 1)
		if !ok || event.Fee1 != tc.fee {
			t.Fatalf("reverse amount %d: %#v ok=%v", tc.amount, event, ok)
		}
	}
}
