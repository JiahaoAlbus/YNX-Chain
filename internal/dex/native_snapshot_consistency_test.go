package dex

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestNativePollRejectsMixedPoolEventAndAssetObservations(t *testing.T) {
	var mode atomic.Int32
	now := time.Now().UTC().Truncate(time.Second)
	block1, block2 := strings.Repeat("a", 64), strings.Repeat("b", 64)
	tx1, tx2 := "0x"+strings.Repeat("1", 64), "0x"+strings.Repeat("2", 64)
	account := "0x" + strings.Repeat("3", 40)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var items any
		switch r.URL.Path {
		case "/dex/assets":
			items = []nativeAsset{{ID: "test-asset", Symbol: "T", Name: "Test", Decimals: 0}}
			if mode.Load() == 3 {
				items = []nativeAsset{}
			}
		case "/dex/pools":
			pool := nativePool{ID: "dex_test", Asset0: "YNXT", Asset1: "test-asset", Reserve0: 0, Reserve1: 0, FeeBps: 30, TotalShares: 0, UpdatedAt: now, TxHash: tx1, BlockHeight: 9, BlockHash: block1}
			if mode.Load() == 1 {
				pool.TxHash, pool.BlockHeight, pool.BlockHash, pool.UpdatedAt = tx2, 10, block2, now.Add(time.Second)
			}
			items = []nativePool{pool}
		case "/dex/events":
			first := nativeEvent{ID: "pool-event-000000000001", Type: "dex_pool_create", PoolID: "dex_test", Signer: account, Asset0: "YNXT", Asset1: "test-asset", OccurredAt: now, TxHash: tx1, BlockHeight: 9, BlockHash: block1}
			if mode.Load() == 5 {
				first.Asset0, first.Asset1 = first.Asset1, first.Asset0
			}
			second := nativeEvent{ID: "pool-event-000000000002", Type: "dex_liquidity_add", PoolID: "dex_test", Signer: account, Asset0: "YNXT", Asset1: "test-asset", Amount0: 100, Amount1: 200, Shares: 100, OccurredAt: now.Add(time.Second), TxHash: tx2, BlockHeight: 10, BlockHash: block2}
			events := []nativeEvent{first}
			if mode.Load() == 2 {
				events = append(events, second)
			}
			if mode.Load() == 4 {
				events = []nativeEvent{second, first}
			}
			items = events
		default:
			http.NotFound(w, r)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"items": items})
	}))
	defer upstream.Close()
	path := filepath.Join(t.TempDir(), "state.json")
	store, err := OpenStore(path, testSecret)
	if err != nil {
		t.Fatal(err)
	}
	poller, err := NewNativePoller(store, NativePollerConfig{RESTURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := poller.PollOnce(context.Background()); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, value := range []int32{1, 2, 3, 4, 5} {
		mode.Store(value)
		if advanced, err := poller.PollOnce(context.Background()); err == nil || advanced {
			t.Fatalf("mode %d accepted mixed state: %v %v", value, advanced, err)
		}
		if poller.NativeSnapshot().Fresh {
			t.Fatalf("mode %d marked fresh", value)
		}
		after, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(before, after) {
			t.Fatalf("mode %d changed original state: %v", value, err)
		}
	}
	mode.Store(0)
	if _, err := poller.PollOnce(context.Background()); err != nil || !poller.NativeSnapshot().Fresh {
		t.Fatalf("stable source did not recover: %v", err)
	}
}

func TestNativePollRejectsOmittedPreviouslyObservedEvent(t *testing.T) {
	var omit atomic.Bool
	now := time.Now().UTC().Add(-time.Minute).Truncate(time.Second)
	block := strings.Repeat("a", 64)
	tx1, tx2 := "0x"+strings.Repeat("1", 64), "0x"+strings.Repeat("2", 64)
	account := "0x" + strings.Repeat("3", 40)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var items any
		switch r.URL.Path {
		case "/dex/assets":
			items = []nativeAsset{{ID: "test-asset", Symbol: "T", Name: "Test", Decimals: 0}}
		case "/dex/pools":
			items = []nativePool{{ID: "dex_test", Asset0: "YNXT", Asset1: "test-asset", Reserve0: 100, Reserve1: 200, FeeBps: 30, TotalShares: 100, UpdatedAt: now.Add(time.Second), TxHash: tx2, BlockHeight: 9, BlockHash: block}}
		case "/dex/events":
			first := nativeEvent{ID: "pool-event-000000000001", Type: "dex_pool_create", PoolID: "dex_test", Signer: account, Asset0: "YNXT", Asset1: "test-asset", OccurredAt: now, TxHash: tx1, BlockHeight: 9, BlockHash: block}
			last := nativeEvent{ID: "pool-event-000000000002", Type: "dex_liquidity_add", PoolID: "dex_test", Signer: account, Asset0: "YNXT", Asset1: "test-asset", Amount0: 100, Amount1: 200, Shares: 100, OccurredAt: now.Add(time.Second), TxHash: tx2, BlockHeight: 9, BlockHash: block}
			items = []nativeEvent{first, last}
			if omit.Load() {
				items = []nativeEvent{last}
			}
		default:
			http.NotFound(w, r)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"items": items})
	}))
	defer upstream.Close()
	path := filepath.Join(t.TempDir(), "state.json")
	store, err := OpenStore(path, testSecret)
	if err != nil {
		t.Fatal(err)
	}
	poller, err := NewNativePoller(store, NativePollerConfig{RESTURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := poller.PollOnce(context.Background()); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	omit.Store(true)
	if advanced, err := poller.PollOnce(context.Background()); err == nil || advanced {
		t.Fatalf("omitted original accepted: %v %v", advanced, err)
	}
	if poller.NativeSnapshot().Fresh {
		t.Fatal("omitted history remained fresh")
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("original history changed")
	}
	omit.Store(false)
	if _, err := poller.PollOnce(context.Background()); err != nil || !poller.NativeSnapshot().Fresh {
		t.Fatalf("identical replay did not recover: %v", err)
	}
}
