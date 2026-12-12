package dex

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
)

type fixedNativeSnapshot struct{ value NativeSnapshot }

func TestNativeInFlightFailureFencesHTTPAndMarksSnapshotStale(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(entered)
		<-release
		http.Error(w, "fixture unavailable", http.StatusServiceUnavailable)
	}))
	defer upstream.Close()
	store, err := OpenStore(filepath.Join(t.TempDir(), "state.json"), testSecret)
	if err != nil {
		t.Fatal(err)
	}
	poller, err := NewNativePoller(store, NativePollerConfig{RESTURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	poller.snapshot = NativeSnapshot{Source: NativeSnapshotSource, UpdatedAt: time.Now(), Fresh: true}
	server, err := NewServer(store, buildinfo.Info{}, strings.Repeat("i", 32), nil)
	if err != nil {
		t.Fatal(err)
	}
	server.SetTokenProvider(poller)
	pollDone := make(chan error, 1)
	go func() { _, err := poller.PollOnce(context.Background()); pollDone <- err }()
	<-entered
	if poller.NativeSnapshot().Fresh {
		close(release)
		t.Fatal("in-flight snapshot remained fresh")
	}
	readDone := make(chan int, 1)
	go func() {
		response := httptest.NewRecorder()
		server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/v1/transactions", nil))
		readDone <- response.Code
	}()
	select {
	case code := <-readDone:
		close(release)
		t.Fatalf("read escaped in-flight poll: %d", code)
	case <-time.After(30 * time.Millisecond):
	}
	close(release)
	if err := <-pollDone; err == nil {
		t.Fatal("failed upstream accepted")
	}
	if code := <-readDone; code != http.StatusServiceUnavailable {
		t.Fatalf("failed poll read=%d", code)
	}
}

func (s fixedNativeSnapshot) NativeSnapshot() NativeSnapshot { return s.value }

func TestNativeFreshnessRequiresConsistentSourceAndTime(t *testing.T) {
	for _, tc := range []struct {
		name     string
		snapshot NativeSnapshot
		want     bool
	}{
		{"current", NativeSnapshot{Source: NativeSnapshotSource, UpdatedAt: time.Now().Add(-time.Second), Fresh: true}, true},
		{"other source", NativeSnapshot{Source: "other", UpdatedAt: time.Now().Add(-time.Second), Fresh: true}, false},
		{"future", NativeSnapshot{Source: NativeSnapshotSource, UpdatedAt: time.Now().Add(time.Hour), Fresh: true}, false},
		{"failed poll", NativeSnapshot{Source: NativeSnapshotSource, UpdatedAt: time.Now().Add(-time.Second)}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := &Server{nativeProvider: fixedNativeSnapshot{tc.snapshot}}
			if got := server.nativeMarketFresh(); got != tc.want {
				t.Fatalf("fresh=%v", got)
			}
		})
	}
}

func TestNativePollerIndexesAuthoritativePoolEventsAndCurrentReserves(t *testing.T) {
	now := time.Now().UTC().Add(-time.Second)
	blockHash := strings.Repeat("a", 64)
	txCreate := "0x" + strings.Repeat("b", 64)
	txLiquidity := "0x" + strings.Repeat("c", 64)
	account := "0x" + strings.Repeat("1", 40)
	var failUpstream atomic.Bool
	upstream := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if failUpstream.Load() {
			http.Error(response, "fixture unavailable", http.StatusServiceUnavailable)
			return
		}
		response.Header().Set("Content-Type", "application/json")
		switch request.URL.Path {
		case "/dex/assets":
			_ = json.NewEncoder(response).Encode(map[string]any{"items": []map[string]any{{"id": "ynx-usd-test", "symbol": "YUSDT", "name": "YNX USD Test Asset", "decimals": 6}}})
		case "/dex/pools":
			_ = json.NewEncoder(response).Encode(map[string]any{"items": []map[string]any{{"schemaVersion": 1, "id": "dex_ynxt_yusdt", "kind": "ynx-cpmm-v1", "asset0": "YNXT", "asset1": "ynx-usd-test", "reserve0": 100_000, "reserve1": 200_000, "feeBps": 30, "totalShares": 141_421, "shares": map[string]int64{account: 141_421}, "updatedAt": now, "transactionHash": txLiquidity, "blockHeight": 9, "blockHash": blockHash}}})
		case "/dex/events":
			_ = json.NewEncoder(response).Encode(map[string]any{"items": []map[string]any{
				{"schemaVersion": 1, "id": "asset-event-000000000001", "type": "dex_asset_create", "signer": account, "asset0": "ynx-usd-test", "amount0": 2_000_000, "occurredAt": now, "transactionHash": "0x" + strings.Repeat("d", 64), "blockHeight": 9, "blockHash": blockHash},
				{"schemaVersion": 1, "id": "pool-event-000000000001", "type": "dex_pool_create", "poolId": "dex_ynxt_yusdt", "signer": account, "asset0": "YNXT", "asset1": "ynx-usd-test", "occurredAt": now, "transactionHash": txCreate, "blockHeight": 9, "blockHash": blockHash},
				{"schemaVersion": 1, "id": "pool-event-000000000002", "type": "dex_liquidity_add", "poolId": "dex_ynxt_yusdt", "signer": account, "asset0": "YNXT", "asset1": "ynx-usd-test", "amount0": 100_000, "amount1": 200_000, "shares": 141_421, "occurredAt": now, "transactionHash": txLiquidity, "blockHeight": 9, "blockHash": blockHash},
			}})
		default:
			http.NotFound(response, request)
		}
	}))
	defer upstream.Close()
	statePath := filepath.Join(t.TempDir(), "state.json")
	secret := []byte("0123456789abcdef0123456789abcdef")
	store, err := OpenStore(statePath, secret)
	if err != nil {
		t.Fatal(err)
	}
	poller, err := NewNativePoller(store, NativePollerConfig{RESTURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	advanced, err := poller.PollOnce(context.Background())
	if err != nil || !advanced {
		t.Fatalf("native poll did not advance: %v %v", advanced, err)
	}
	if len(store.Events()) != 3 || len(store.Pools()) != 1 {
		t.Fatalf("native pool history was not indexed: events=%+v pools=%+v", store.Events(), store.Pools())
	}
	if tokens := poller.Tokens(); len(tokens) != 2 || tokens[0].Address != "YNXT" || tokens[1].Address != "ynx-usd-test" {
		t.Fatalf("authoritative native asset registry was not retained: %+v", tokens)
	}
	snapshot := poller.NativeSnapshot()
	if snapshot.Source != NativeSnapshotSource || len(snapshot.Pools) != 1 || snapshot.Pools[0].TotalShares != 141_421 || len(snapshot.Events) != 3 || snapshot.UpdatedAt.IsZero() {
		t.Fatalf("authoritative native snapshot was not retained: %+v", snapshot)
	}
	server := &Server{nativeProvider: poller, store: store, sourceReady: true, authorizer: lpFixtureAuthorizer{account}}
	server.SetTokenProvider(poller)
	handler := server.Handler()
	lpRequest := httptest.NewRequest(http.MethodGet, "/v1/account/lp-balances", nil)
	lpRequest.Header.Set("X-YNX-Product-Session-Proof", strings.Repeat("p", 120))
	lpResponse := httptest.NewRecorder()
	handler.ServeHTTP(lpResponse, lpRequest)
	if lpResponse.Code != http.StatusOK || !strings.Contains(lpResponse.Body.String(), `"shares":"141421"`) || !strings.Contains(lpResponse.Body.String(), `"historyComplete":false`) {
		t.Fatalf("observed shares: %d %s", lpResponse.Code, lpResponse.Body.String())
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/v1/transactions", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("fresh indexed events unavailable: %d", response.Code)
	}
	response = httptest.NewRecorder()
	server.nativeSnapshot(response, httptest.NewRequest(http.MethodGet, "/v1/native-snapshot", nil))
	if response.Code != http.StatusOK || response.Header().Get("Cache-Control") != "no-store" || !strings.Contains(response.Body.String(), `"totalShares":141421`) {
		t.Fatalf("native snapshot API is incomplete: status=%d headers=%v body=%s", response.Code, response.Header(), response.Body.String())
	}
	pool := store.Pools()[0]
	if pool.Address != "dex_ynxt_yusdt" || pool.ContractVersion != "ynx-native-dex-cpmm-v1" || pool.Reserve0 != "100000" || pool.Reserve1 != "200000" || pool.FeeBps != 30 {
		t.Fatalf("native current reserves were not retained: %+v", pool)
	}
	advanced, err = poller.PollOnce(context.Background())
	if err != nil || advanced || len(store.Events()) != 3 {
		t.Fatalf("native replay was not idempotent: %v %v events=%d", advanced, err, len(store.Events()))
	}
	results := make(chan error, 2)
	for i := 0; i < 2; i++ {
		go func() {
			_, err := poller.PollOnce(context.Background())
			results <- err
		}()
	}
	for i := 0; i < 2; i++ {
		if err := <-results; err != nil {
			t.Fatalf("concurrent poll: %v", err)
		}
	}
	if len(store.Events()) != 3 {
		t.Fatal("concurrent polling duplicated events")
	}
	failUpstream.Store(true)
	if _, err := poller.PollOnce(context.Background()); err == nil {
		t.Fatal("upstream failure accepted")
	}
	for _, path := range []string{"/v1/pools", "/v1/tokens", "/v1/swaps", "/v1/liquidity", "/v1/transactions", "/v1/analytics", "/v1/prices", "/v1/twap", "/v1/fees", "/v1/candles", "/v1/account/positions", FinanceReadRoute} {
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, path, nil))
		if response.Code != http.StatusServiceUnavailable {
			t.Fatalf("stale %s returned %d", path, response.Code)
		}
	}
	response = httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/internal/v1/events", strings.NewReader("{}")))
	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("external writer not fenced: %d", response.Code)
	}
	response = httptest.NewRecorder()
	server.nativeSnapshot(response, httptest.NewRequest(http.MethodGet, "/v1/native-snapshot", nil))
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"fresh":false`) || response.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("failed poll presented as fresh: %d %s", response.Code, response.Body.String())
	}
	response = httptest.NewRecorder()
	server.health(response, httptest.NewRequest(http.MethodGet, "/health", nil))
	if !strings.Contains(response.Body.String(), `"marketAvailable":false`) {
		t.Fatalf("failed poll presented as available: %s", response.Body.String())
	}
	response = httptest.NewRecorder()
	server.pools(response, httptest.NewRequest(http.MethodGet, "/v1/pools", nil))
	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("stale pool snapshot was returned as current: %d", response.Code)
	}
	failUpstream.Store(false)
	if _, err := poller.PollOnce(context.Background()); err != nil || !poller.NativeSnapshot().Fresh {
		t.Fatalf("successful recovery did not restore freshness: %v", err)
	}
	response = httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/v1/transactions", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("successful recovery did not reopen events: %d", response.Code)
	}
	response = httptest.NewRecorder()
	server.health(response, httptest.NewRequest(http.MethodGet, "/health", nil))
	if !strings.Contains(response.Body.String(), `"marketAvailable":true`) {
		t.Fatalf("recovered market not available: %s", response.Body.String())
	}
	if !strings.Contains(response.Body.String(), `"sourceAuthenticated":false`) || !strings.Contains(response.Body.String(), `"snapshotCoverageProven":false`) {
		t.Fatalf("local freshness claimed authority: %s", response.Body.String())
	}
	response = httptest.NewRecorder()
	server.pools(response, httptest.NewRequest(http.MethodGet, "/v1/pools", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("recovered pool snapshot unavailable: %d", response.Code)
	}
	restored, err := OpenStore(statePath, secret)
	if err != nil || len(restored.Events()) != 3 || restored.Pools()[0].Reserve0 != "100000" {
		t.Fatalf("native index did not survive integrity-checked restart: %+v %v", restored, err)
	}
}

func TestNativePollerRejectsMalformedKnownPoolEvents(t *testing.T) {
	for _, tc := range []struct {
		name, poolID string
		amount       int64
	}{
		{"negative input", "dex_ynxt_yusdt", -1},
		{"unknown pool", "dex_missing", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			now := time.Now().UTC().Add(-time.Second)
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var items any
				switch r.URL.Path {
				case "/dex/assets":
					items = []any{}
				case "/dex/pools":
					items = []nativePool{{ID: "dex_ynxt_yusdt", Asset0: "YNXT", Asset1: "ynx-usd-test", FeeBps: 30, BlockHeight: 9, BlockHash: strings.Repeat("a", 64), TxHash: "0x" + strings.Repeat("b", 64), UpdatedAt: now}}
				case "/dex/events":
					items = []nativeEvent{
						{ID: "valid-first-event", Type: "dex_pool_create", PoolID: "dex_ynxt_yusdt", Signer: "0x" + strings.Repeat("1", 40), OccurredAt: now, TxHash: "0x" + strings.Repeat("c", 64), BlockHeight: 9, BlockHash: strings.Repeat("a", 64)},
						{ID: "bad-event", Type: "dex_swap_exact_input", PoolID: tc.poolID, Asset0: "YNXT", Asset1: "ynx-usd-test", Amount0: tc.amount, Amount1: 1},
					}
				default:
					http.NotFound(w, r)
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"items": items})
			}))
			defer upstream.Close()
			store, err := OpenStore(filepath.Join(t.TempDir(), "state.json"), testSecret)
			if err != nil {
				t.Fatal(err)
			}
			poller, err := NewNativePoller(store, NativePollerConfig{RESTURL: upstream.URL, Client: upstream.Client()})
			if err != nil {
				t.Fatal(err)
			}
			if advanced, err := poller.PollOnce(context.Background()); err == nil || advanced {
				t.Fatalf("bad event accepted: advanced=%v err=%v", advanced, err)
			}
			if len(store.Events()) != 0 || poller.NativeSnapshot().Fresh {
				t.Fatal("bad event published as a fresh snapshot")
			}
		})
	}
}

func TestNativePollerRejectsMalformedTrailingJSON(t *testing.T) {
	for _, body := range []string{`{"items":[]} trailing`, `{"items":[]} {}`, `{"items":[]} {`} {
		t.Run(body, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(body))
			}))
			defer upstream.Close()
			store, err := OpenStore(filepath.Join(t.TempDir(), "state.json"), testSecret)
			if err != nil {
				t.Fatal(err)
			}
			poller, err := NewNativePoller(store, NativePollerConfig{RESTURL: upstream.URL, Client: upstream.Client()})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := poller.PollOnce(context.Background()); err == nil {
				t.Fatal("accepted trailing JSON")
			}
		})
	}
}

func TestNativePollerRejectsDuplicatePools(t *testing.T) {
	pool := nativePool{ID: "dex_ynxt_yusdt", Asset0: "YNXT", Asset1: "ynx-usd-test", FeeBps: 30, UpdatedAt: time.Now().UTC(), BlockHeight: 9, BlockHash: strings.Repeat("a", 64), TxHash: "0x" + strings.Repeat("b", 64)}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		items := any([]nativeAsset{{ID: "ynx-usd-test", Symbol: "YUSDT", Name: "Test asset", Decimals: 6}})
		if r.URL.Path == "/dex/pools" {
			items = []nativePool{pool, pool}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"items": items})
	}))
	defer upstream.Close()
	store, err := OpenStore(filepath.Join(t.TempDir(), "state.json"), testSecret)
	if err != nil {
		t.Fatal(err)
	}
	poller, err := NewNativePoller(store, NativePollerConfig{RESTURL: upstream.URL, Client: upstream.Client()})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := poller.PollOnce(context.Background()); err == nil || !strings.Contains(err.Error(), "duplicate") {
		t.Fatalf("duplicate pools accepted: %v", err)
	}
	if len(store.Events()) != 0 {
		t.Fatal("duplicate pools modified the index")
	}
}

func TestNativePollerRequiresExplicitLists(t *testing.T) {
	for _, path := range []string{"/dex/assets", "/dex/pools", "/dex/events"} {
		for _, body := range []string{`{}`, `{"items":null}`} {
			t.Run(path+body, func(t *testing.T) {
				upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if r.URL.Path == path {
						_, _ = w.Write([]byte(body))
						return
					}
					_, _ = w.Write([]byte(`{"items":[]}`))
				}))
				defer upstream.Close()
				store, err := OpenStore(filepath.Join(t.TempDir(), "state.json"), testSecret)
				if err != nil {
					t.Fatal(err)
				}
				poller, err := NewNativePoller(store, NativePollerConfig{RESTURL: upstream.URL, Client: upstream.Client()})
				if err != nil {
					t.Fatal(err)
				}
				if _, err := poller.PollOnce(context.Background()); err == nil {
					t.Fatal("missing list accepted as empty")
				}
				if poller.NativeSnapshot().Fresh || len(store.Events()) != 0 {
					t.Fatal("incomplete response published")
				}
			})
		}
	}
}

func TestNativePollerRejectsDuplicateAssets(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"items":[{"id":"ynx-usd-test","symbol":"TEST","name":"Test","decimals":6},{"id":"ynx-usd-test","symbol":"TEST","name":"Test","decimals":6}]}`))
	}))
	defer upstream.Close()
	store, err := OpenStore(filepath.Join(t.TempDir(), "state.json"), testSecret)
	if err != nil {
		t.Fatal(err)
	}
	poller, err := NewNativePoller(store, NativePollerConfig{RESTURL: upstream.URL, Client: upstream.Client()})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := poller.PollOnce(context.Background()); err == nil || !strings.Contains(err.Error(), "duplicate") {
		t.Fatalf("duplicate assets accepted: %v", err)
	}
}

func TestNativePollerHistoricalReplayDoesNotChangeWhenCurrentPoolAdvances(t *testing.T) {
	now := time.Now().UTC().Add(-time.Minute)
	blockHash1, blockHash2 := strings.Repeat("a", 64), strings.Repeat("b", 64)
	txCreate := "0x" + strings.Repeat("c", 64)
	txSwap := "0x" + strings.Repeat("d", 64)
	account := "0x" + strings.Repeat("1", 40)
	advancedPool := false
	upstream := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		response.Header().Set("Content-Type", "application/json")
		switch request.URL.Path {
		case "/dex/assets":
			_ = json.NewEncoder(response).Encode(map[string]any{"items": []map[string]any{{"id": "ynx-usd-test", "symbol": "YUSDT", "name": "YNX USD Test Asset", "decimals": 6}}})
		case "/dex/pools":
			pool := map[string]any{"id": "dex_ynxt_yusdt", "asset0": "YNXT", "asset1": "ynx-usd-test", "reserve0": 0, "reserve1": 0, "feeBps": 30, "updatedAt": now, "transactionHash": txCreate, "blockHeight": 9, "blockHash": blockHash1}
			if advancedPool {
				pool["reserve0"], pool["reserve1"], pool["updatedAt"], pool["transactionHash"], pool["blockHeight"], pool["blockHash"] = 95, 210, now.Add(time.Minute), txSwap, 10, blockHash2
			}
			_ = json.NewEncoder(response).Encode(map[string]any{"items": []map[string]any{pool}})
		case "/dex/events":
			events := []map[string]any{{"id": "pool-event-000000000001", "type": "dex_pool_create", "poolId": "dex_ynxt_yusdt", "signer": account, "asset0": "YNXT", "asset1": "ynx-usd-test", "occurredAt": now, "transactionHash": txCreate, "blockHeight": 9, "blockHash": blockHash1}}
			if advancedPool {
				events = append(events, map[string]any{"id": "pool-event-000000000002", "type": "dex_swap_exact_input", "poolId": "dex_ynxt_yusdt", "signer": account, "asset0": "YNXT", "asset1": "ynx-usd-test", "amount0": 5, "amount1": 10, "occurredAt": now.Add(time.Minute), "transactionHash": txSwap, "blockHeight": 10, "blockHash": blockHash2})
			}
			_ = json.NewEncoder(response).Encode(map[string]any{"items": events})
		default:
			http.NotFound(response, request)
		}
	}))
	defer upstream.Close()
	store, err := OpenStore(filepath.Join(t.TempDir(), "state.json"), []byte("0123456789abcdef0123456789abcdef"))
	if err != nil {
		t.Fatal(err)
	}
	poller, err := NewNativePoller(store, NativePollerConfig{RESTURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	if changed, err := poller.PollOnce(context.Background()); err != nil || !changed || len(store.Events()) != 2 {
		t.Fatalf("initial poll: changed=%v err=%v events=%+v", changed, err, store.Events())
	}
	advancedPool = true
	if changed, err := poller.PollOnce(context.Background()); err != nil || !changed || len(store.Events()) != 4 {
		t.Fatalf("advanced poll: changed=%v err=%v events=%+v", changed, err, store.Events())
	}
	if changed, err := poller.PollOnce(context.Background()); err != nil || changed || len(store.Events()) != 4 {
		t.Fatalf("stable replay: changed=%v err=%v events=%+v", changed, err, store.Events())
	}
	pools := store.Pools()
	if len(pools) != 1 || pools[0].Reserve0 != "95" || pools[0].Reserve1 != "210" || pools[0].UpdatedBlock != 10 {
		t.Fatalf("current pool snapshot not retained: %+v", pools)
	}
}
