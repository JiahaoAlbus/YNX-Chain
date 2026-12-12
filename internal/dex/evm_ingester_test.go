package dex

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
)

func TestEVMPollerConfirmedDecodeRestartAndReorg(t *testing.T) {
	factory := "0x00000000000000000000000000000000000000f1"
	pool := "0x0000000000000000000000000000000000000011"
	token0 := "0x0000000000000000000000000000000000000001"
	token1 := "0x0000000000000000000000000000000000000002"
	account := "0x00000000000000000000000000000000000000a1"
	var reorgFrom atomic.Uint64
	reorgFrom.Store(14)
	blockHash := func(number uint64, reorg bool) string {
		offset := uint64(0)
		if reorg && number >= reorgFrom.Load() {
			offset = 10_000
			if reorgFrom.Load() == 10 {
				offset = 20_000
			}
		}
		return fmt.Sprintf("0x%064x", number+offset)
	}
	txFactory, txLP := fmt.Sprintf("0x%064x", 91), fmt.Sprintf("0x%064x", 92)
	var reorganized atomic.Bool
	rpc := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		var call struct {
			Method string            `json:"method"`
			Params []json.RawMessage `json:"params"`
			ID     any               `json:"id"`
		}
		if err := json.NewDecoder(request.Body).Decode(&call); err != nil {
			t.Error(err)
			return
		}
		var result any
		switch call.Method {
		case "eth_chainId":
			result = "0x1917"
		case "eth_blockNumber":
			result = "0x14"
		case "eth_getBlockByNumber":
			var number string
			_ = json.Unmarshal(call.Params[0], &number)
			parsed, _ := parseQuantity(number)
			result = evmBlock{Number: number, Hash: blockHash(parsed, reorganized.Load()), Timestamp: fmt.Sprintf("0x%x", time.Now().Add(-time.Hour).Unix())}
		case "eth_getLogs":
			var filter map[string]json.RawMessage
			_ = json.Unmarshal(call.Params[0], &filter)
			var address string
			if json.Unmarshal(filter["address"], &address) == nil {
				if !reorganized.Load() {
					result = []evmLog{{Address: factory, Topics: []string{eventTopics["pool-created"], abiAddress(token0), abiAddress(token1)}, Data: "0x" + abiWordAddress(pool) + abiUint(1), BlockNumber: "0xa", BlockHash: blockHash(10, false), TxHash: txFactory, LogIndex: "0x0"}}
				} else {
					result = []evmLog{}
				}
			} else if !reorganized.Load() {
				zero := "0x0000000000000000000000000000000000000000"
				result = []evmLog{
					{Address: pool, Topics: []string{eventTopics["transfer"], abiAddress(zero), abiAddress(account)}, Data: "0x" + abiUint(500), BlockNumber: "0x11", BlockHash: blockHash(17, false), TxHash: txLP, LogIndex: "0x0"},
					{Address: pool, Topics: []string{eventTopics["sync"]}, Data: "0x" + abiUint(1_000) + abiUint(2_000), BlockNumber: "0x11", BlockHash: blockHash(17, false), TxHash: txLP, LogIndex: "0x1"},
					{Address: pool, Topics: []string{eventTopics["mint"], abiAddress(account), abiAddress(account)}, Data: "0x" + abiUint(1_000) + abiUint(2_000), BlockNumber: "0x11", BlockHash: blockHash(17, false), TxHash: txLP, LogIndex: "0x2"},
				}
			} else {
				result = []evmLog{}
			}
		case "eth_call":
			var args map[string]string
			_ = json.Unmarshal(call.Params[0], &args)
			switch args["data"] {
			case lpProtectionSelector:
				result = "0x" + abiUint(0)
			case baseSwapFeeSelector:
				result = "0x" + abiUint(30)
			default:
				result = "0x" + abiUint(5_000) + abiUint(2_500) + abiUint(uint64(time.Now().Add(-time.Hour).Unix()))
			}
		default:
			t.Errorf("unexpected method %s", call.Method)
			result = nil
		}
		_ = json.NewEncoder(response).Encode(map[string]any{"jsonrpc": "2.0", "id": call.ID, "result": result})
	}))
	defer rpc.Close()
	directory := t.TempDir()
	store, err := OpenStore(filepath.Join(directory, "state.json"), testSecret)
	if err != nil {
		t.Fatal(err)
	}
	cfg := EVMPollerConfig{RPCURL: rpc.URL, Factory: factory, StartBlock: 10, Confirmations: 2, BlockRange: 9, ReorgDepth: 4, CursorPath: filepath.Join(directory, "cursor.json"), CursorSecret: testSecret}
	poller, err := NewEVMPoller(store, cfg)
	if err != nil {
		t.Fatal(err)
	}
	server, err := NewServer(store, buildinfo.Info{}, strings.Repeat("i", 32), nil)
	if err != nil {
		t.Fatal(err)
	}
	server.SetRuntimeBoundary(true, false)
	server.SetEVMMarketReader(poller)
	handler := server.Handler()
	checkMarket := func(want int) {
		t.Helper()
		for _, path := range []string{"/v1/pools", "/v1/swaps", "/v1/liquidity", "/v1/transactions", "/v1/analytics", "/v1/prices", "/v1/twap", "/v1/fees", "/v1/candles", "/v1/account/positions", FinanceReadRoute} {
			response := httptest.NewRecorder()
			handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, path, nil))
			if want == http.StatusServiceUnavailable && response.Code != want {
				t.Fatalf("%s: %d", path, response.Code)
			}
			if want == http.StatusOK && path == "/v1/pools" && response.Code != want {
				t.Fatalf("%s: %d", path, response.Code)
			}
		}
	}
	checkMarket(http.StatusServiceUnavailable)
	advanced, err := poller.PollOnce(context.Background())
	if err != nil || !advanced {
		t.Fatalf("poll: %v %v", advanced, err)
	}
	if len(store.Events()) != 4 {
		t.Fatalf("events=%d", len(store.Events()))
	}
	checkMarket(http.StatusOK)
	// Simulate restart with the old cursor after the event file was saved.
	// A changed RPC result must not advance over an omitted original event.
	partialCfg := cfg
	partialCfg.CursorPath = filepath.Join(directory, "old-cursor.json")
	partialStore, err := OpenStore(filepath.Join(directory, "state.json"), testSecret)
	if err != nil {
		t.Fatal(err)
	}
	partial, err := NewEVMPoller(partialStore, partialCfg)
	if err != nil {
		t.Fatal(err)
	}
	partialServer, err := NewServer(partialStore, buildinfo.Info{}, strings.Repeat("i", 32), nil)
	if err != nil {
		t.Fatal(err)
	}
	partialServer.SetEVMMarketReader(partial)
	before, err := os.ReadFile(filepath.Join(directory, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	reorganized.Store(true)
	advanced, err = partial.PollOnce(context.Background())
	reorganized.Store(false)
	if err == nil || advanced || partial.cursor.NextBlock != cfg.StartBlock {
		t.Fatalf("partial replay advanced: %v %v %#v", advanced, err, partial.cursor)
	}
	partialResponse := httptest.NewRecorder()
	partialServer.Handler().ServeHTTP(partialResponse, httptest.NewRequest(http.MethodGet, "/v1/pools", nil))
	if partialResponse.Code != http.StatusServiceUnavailable {
		t.Fatalf("unresolved state served: %d", partialResponse.Code)
	}
	after, err := os.ReadFile(filepath.Join(directory, "state.json"))
	if err != nil || !bytes.Equal(before, after) {
		t.Fatalf("partial replay changed original events: %v", err)
	}
	if _, err := os.Stat(partialCfg.CursorPath); !os.IsNotExist(err) {
		t.Fatalf("partial replay wrote cursor: %v", err)
	}
	var transfer *Event
	for _, event := range store.Events() {
		if event.Type == "lp-transfer" {
			copy := event
			transfer = &copy
		}
	}
	if transfer == nil || !isZeroAddress(transfer.Account) || transfer.ToAccount != account || transfer.LPAmount != "500" {
		t.Fatalf("original LP transfer not retained: %#v", transfer)
	}
	reopened, err := OpenStore(filepath.Join(directory, "state.json"), testSecret)
	if err != nil || len(reopened.Events()) != 4 {
		t.Fatalf("reopen transfer ledger: %v", err)
	}
	if positions, err := store.Positions(account); err == nil || positions != nil {
		t.Fatalf("incomplete EVM position accepted: %#v %v", positions, err)
	}
	if pools := store.Pools(); len(pools) != 1 || pools[0].FeeBps != 30 {
		t.Fatalf("pool fee provenance=%#v", pools)
	}
	restarted, err := NewEVMPoller(store, cfg)
	if err != nil || restarted.cursor.NextBlock != 19 || len(restarted.cursor.Pools) != 1 {
		t.Fatalf("restart=%#v %v", restarted, err)
	}
	for _, altered := range []EVMPollerConfig{
		func() EVMPollerConfig { c := cfg; c.Factory = "0x00000000000000000000000000000000000000f2"; return c }(),
		func() EVMPollerConfig { c := cfg; c.StartBlock++; return c }(),
	} {
		if _, err := NewEVMPoller(store, altered); err == nil || !strings.Contains(err.Error(), "source binding") {
			t.Fatalf("cursor from another source accepted: %v", err)
		}
	}
	reorganized.Store(true)
	if err := restarted.recoverReorg(context.Background()); err != nil {
		t.Fatalf("reorg recovery: %v", err)
	}
	restarted, err = NewEVMPoller(store, cfg)
	if err != nil || restarted.cursor.NextBlock != 11 || restarted.cursor.LastBlockHash != blockHash(10, false) {
		t.Fatalf("restart after rewind: %#v %v", restarted, err)
	}
	advanced, err = restarted.PollOnce(context.Background())
	if err != nil || !advanced {
		t.Fatalf("reorg poll: %v %v", advanced, err)
	}
	if events := store.Events(); len(events) != 1 || events[0].Type != "pool-created" {
		t.Fatalf("reorg events=%#v", events)
	}
	data, _ := os.ReadFile(cfg.CursorPath)
	data = bytes.Replace(data, []byte(`"nextBlock": 19`), []byte(`"nextBlock": 22`), 1)
	_ = os.WriteFile(cfg.CursorPath, data, 0o600)
	if _, err := NewEVMPoller(store, cfg); err == nil || !strings.Contains(err.Error(), "integrity") {
		t.Fatalf("tampered cursor accepted: %v", err)
	}
	// A reorg deeper than the configured hint must not preserve the old pool.
	// No earlier event anchor exists, so the safe boundary is the start block.
	reorgFrom.Store(10)
	if err := restarted.recoverReorg(context.Background()); err != nil {
		t.Fatalf("deep reorg: %v", err)
	}
	if restarted.cursor.NextBlock != cfg.StartBlock || len(restarted.cursor.Pools) != 0 || len(store.Events()) != 0 {
		t.Fatalf("deep reorg retained unverified history: cursor=%#v events=%#v", restarted.cursor, store.Events())
	}
}

func TestLegacyCursorIsPreservedAndRejected(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenStore(filepath.Join(dir, "state.json"), testSecret)
	if err != nil {
		t.Fatal(err)
	}
	cfg := EVMPollerConfig{RPCURL: "http://rpc", Factory: "0x0000000000000000000000000000000000000001", StartBlock: 1, CursorPath: filepath.Join(dir, "cursor.json"), CursorSecret: testSecret}
	legacy := &EVMPoller{cfg: cfg, cursor: pollCursor{SchemaVersion: 1, NextBlock: 1, Pools: []poolIdentity{}}}
	if err := legacy.persistCursor(); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(cfg.CursorPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := NewEVMPoller(store, cfg); err == nil || !strings.Contains(err.Error(), "source binding") {
		t.Fatalf("legacy unbound cursor accepted: %v", err)
	}
	after, err := os.ReadFile(cfg.CursorPath)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatalf("legacy cursor changed: %v", err)
	}
}

func TestEVMRPCRejectsOversizedValidPrefix(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		prefix := []byte(`{"jsonrpc":"2.0","id":"ynx-dex","result":"0x1917"}`)
		_, _ = w.Write(prefix)
		_, _ = w.Write(bytes.Repeat([]byte(" "), (8<<20)-len(prefix)))
		_, _ = w.Write([]byte("x"))
	}))
	defer upstream.Close()
	poller := &EVMPoller{cfg: EVMPollerConfig{RPCURL: upstream.URL, Client: upstream.Client()}}
	var result string
	if err := poller.rpc(context.Background(), "eth_chainId", []any{}, &result); err == nil || !strings.Contains(err.Error(), "exceeds") {
		t.Fatalf("oversized response accepted: %q %v", result, err)
	}
}

func TestEVMPollerRejectsNativeStoreWithoutModification(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "state.json")
	store, err := OpenStore(path, testSecret)
	if err != nil {
		t.Fatal(err)
	}
	event := fixture(1, "sync")
	event.ContractVersion, event.BlockHash, event.Pool, event.Token0, event.Token1 = "ynx-native-dex-cpmm-v1", strings.Repeat("a", 64), "dex_test", "YNXT", "test-asset"
	if _, err := store.Append(event); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	cfg := EVMPollerConfig{RPCURL: "http://unused.invalid", Factory: "0x00000000000000000000000000000000000000f1", StartBlock: 100, CursorPath: filepath.Join(dir, "cursor.json"), CursorSecret: testSecret}
	if _, err := NewEVMPoller(store, cfg); err == nil || !strings.Contains(err.Error(), "another authority source") {
		t.Fatalf("mixed source accepted: %v", err)
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("original native state changed")
	}
}

func TestV2CursorAndHistoryArePreservedForExplicitRecovery(t *testing.T) {
	dir := t.TempDir()
	storePath := filepath.Join(dir, "state.json")
	store, err := OpenStore(storePath, testSecret)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.Append(fixture(1, "swap")); err != nil {
		t.Fatal(err)
	}
	cfg := EVMPollerConfig{RPCURL: "http://rpc", Factory: "0x00000000000000000000000000000000000000f1", StartBlock: 100, CursorPath: filepath.Join(dir, "cursor.json"), CursorSecret: testSecret}
	old := &EVMPoller{cfg: cfg, cursor: pollCursor{SchemaVersion: 2, ChainID: ChainID, Factory: cfg.Factory, StartBlock: 100, NextBlock: 102, LastBlockHash: fixture(1, "swap").BlockHash, Pools: []poolIdentity{}}}
	if err := old.persistCursor(); err != nil {
		t.Fatal(err)
	}
	beforeState, err := os.ReadFile(storePath)
	if err != nil {
		t.Fatal(err)
	}
	beforeCursor, err := os.ReadFile(cfg.CursorPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := NewEVMPoller(store, cfg); err == nil || !strings.Contains(err.Error(), "explicit original-history recovery") {
		t.Fatalf("legacy semantics accepted: %v", err)
	}
	afterState, stateErr := os.ReadFile(storePath)
	afterCursor, cursorErr := os.ReadFile(cfg.CursorPath)
	if stateErr != nil || cursorErr != nil || !bytes.Equal(beforeState, afterState) || !bytes.Equal(beforeCursor, afterCursor) {
		t.Fatal("legacy originals changed")
	}
}

func TestV3CursorRetainsUnverifiedLegacyFeeHistory(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenStore(filepath.Join(dir, "state.json"), testSecret)
	if err != nil {
		t.Fatal(err)
	}
	cfg := EVMPollerConfig{RPCURL: "http://rpc", Factory: "0x00000000000000000000000000000000000000f1", StartBlock: 100, CursorPath: filepath.Join(dir, "cursor.json"), CursorSecret: testSecret}
	old := &EVMPoller{cfg: cfg, cursor: pollCursor{SchemaVersion: 3, ChainID: ChainID, Factory: cfg.Factory, StartBlock: 100, NextBlock: 100, Pools: []poolIdentity{}}}
	if err := old.persistCursor(); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(cfg.CursorPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := NewEVMPoller(store, cfg); err == nil || !strings.Contains(err.Error(), "explicit original-history recovery") {
		t.Fatalf("old fee semantics accepted: %v", err)
	}
	after, err := os.ReadFile(cfg.CursorPath)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("original cursor changed")
	}
}

func TestEVMMarketReadWaitsForPollAndRejectsStale(t *testing.T) {
	store, err := OpenStore(filepath.Join(t.TempDir(), "state.json"), testSecret)
	if err != nil {
		t.Fatal(err)
	}
	poller := &EVMPoller{store: store, cfg: EVMPollerConfig{PollInterval: time.Second}, verifiedAt: time.Now()}
	server, err := NewServer(store, buildinfo.Info{}, strings.Repeat("i", 32), nil)
	if err != nil {
		t.Fatal(err)
	}
	server.SetEVMMarketReader(poller)
	handler := server.Handler()
	poller.mu.Lock()
	started, done := make(chan struct{}), make(chan int, 1)
	go func() {
		close(started)
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/v1/pools", nil))
		done <- response.Code
	}()
	<-started
	select {
	case <-done:
		t.Fatal("read bypassed in-flight poll")
	case <-time.After(30 * time.Millisecond):
	}
	// Simulate an in-flight poll failing after its local event write.
	poller.verifiedAt = time.Time{}
	poller.mu.Unlock()
	if code := <-done; code != http.StatusServiceUnavailable {
		t.Fatalf("failed poll read=%d", code)
	}
	poller.mu.Lock()
	poller.verifiedAt = time.Now().Add(-31 * time.Second)
	poller.mu.Unlock()
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/v1/pools", nil))
	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("stale read=%d", response.Code)
	}
	response = httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/internal/v1/events", strings.NewReader("{}")))
	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("external EVM ingestion=%d", response.Code)
	}
}

func TestEVMNoConfirmedRangeDoesNotClearUnresolvedEvents(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenStore(filepath.Join(dir, "state.json"), testSecret)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.Append(fixture(1, "swap")); err != nil {
		t.Fatal(err)
	}
	rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var call struct {
			Method string `json:"method"`
			ID     any    `json:"id"`
		}
		if err := json.NewDecoder(r.Body).Decode(&call); err != nil {
			t.Error(err)
			return
		}
		result := "0x1917"
		if call.Method == "eth_blockNumber" {
			result = "0x1"
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": call.ID, "result": result})
	}))
	defer rpc.Close()
	poller, err := NewEVMPoller(store, EVMPollerConfig{RPCURL: rpc.URL, Factory: "0x00000000000000000000000000000000000000f1", StartBlock: 100, CursorPath: filepath.Join(dir, "cursor.json"), CursorSecret: testSecret})
	if err != nil {
		t.Fatal(err)
	}
	if advanced, err := poller.PollOnce(context.Background()); err == nil || advanced {
		t.Fatalf("ambiguous poll=%v %v", advanced, err)
	}
	if poller.WithMarketRead(func() { t.Error("unresolved event became readable") }) {
		t.Fatal("unresolved event marked ready")
	}
}

func TestEVMHTTPReadWaitsForActualFailedPoll(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var call struct {
			ID any `json:"id"`
		}
		if err := json.NewDecoder(r.Body).Decode(&call); err != nil {
			t.Error(err)
			return
		}
		close(entered)
		<-release
		_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": call.ID, "result": "0x1"})
	}))
	defer rpc.Close()
	dir := t.TempDir()
	store, err := OpenStore(filepath.Join(dir, "state.json"), testSecret)
	if err != nil {
		t.Fatal(err)
	}
	poller, err := NewEVMPoller(store, EVMPollerConfig{RPCURL: rpc.URL, Factory: "0x00000000000000000000000000000000000000f1", StartBlock: 100, CursorPath: filepath.Join(dir, "cursor.json"), CursorSecret: testSecret})
	if err != nil {
		t.Fatal(err)
	}
	poller.verifiedAt = time.Now()
	server, err := NewServer(store, buildinfo.Info{}, strings.Repeat("i", 32), nil)
	if err != nil {
		t.Fatal(err)
	}
	server.SetEVMMarketReader(poller)
	pollDone := make(chan error, 1)
	go func() { _, err := poller.PollOnce(context.Background()); pollDone <- err }()
	<-entered
	readDone := make(chan int, 1)
	go func() {
		response := httptest.NewRecorder()
		server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/v1/pools", nil))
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
		t.Fatal("wrong chain accepted")
	}
	if code := <-readDone; code != http.StatusServiceUnavailable {
		t.Fatalf("read after failed poll=%d", code)
	}
}

func TestEVMPollRejectsMovingRangeBeforeAnyPersistence(t *testing.T) {
	var blockReads atomic.Int32
	rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var call struct {
			Method string            `json:"method"`
			Params []json.RawMessage `json:"params"`
			ID     any               `json:"id"`
		}
		if err := json.NewDecoder(r.Body).Decode(&call); err != nil {
			t.Error(err)
			return
		}
		var result any
		switch call.Method {
		case "eth_chainId":
			result = "0x1917"
		case "eth_blockNumber":
			result = "0xd"
		case "eth_getBlockByNumber":
			var number string
			_ = json.Unmarshal(call.Params[0], &number)
			hash := fmt.Sprintf("0x%064x", 10)
			if number == "0xb" {
				hash = fmt.Sprintf("0x%064x", 100+blockReads.Add(1))
			}
			result = evmBlock{Number: number, Hash: hash, Timestamp: "0x1"}
		case "eth_getLogs":
			var filter map[string]json.RawMessage
			_ = json.Unmarshal(call.Params[0], &filter)
			var address string
			if json.Unmarshal(filter["address"], &address) == nil {
				result = []evmLog{{Address: address, Topics: []string{eventTopics["pool-created"], abiAddress("0x0000000000000000000000000000000000000001"), abiAddress("0x0000000000000000000000000000000000000002")}, Data: "0x" + abiWordAddress("0x0000000000000000000000000000000000000011") + abiUint(1), BlockNumber: "0xa", BlockHash: fmt.Sprintf("0x%064x", 10), TxHash: fmt.Sprintf("0x%064x", 99), LogIndex: "0x0"}}
			} else {
				result = []evmLog{}
			}
		case "eth_call":
			var args map[string]string
			_ = json.Unmarshal(call.Params[0], &args)
			if args["data"] == lpProtectionSelector {
				result = "0x" + abiUint(0)
			} else {
				result = "0x" + abiUint(30)
			}
		default:
			t.Errorf("unexpected method %s", call.Method)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": call.ID, "result": result})
	}))
	defer rpc.Close()
	dir := t.TempDir()
	statePath, cursorPath := filepath.Join(dir, "state.json"), filepath.Join(dir, "cursor.json")
	store, err := OpenStore(statePath, testSecret)
	if err != nil {
		t.Fatal(err)
	}
	poller, err := NewEVMPoller(store, EVMPollerConfig{RPCURL: rpc.URL, Factory: "0x00000000000000000000000000000000000000f1", StartBlock: 10, Confirmations: 2, CursorPath: cursorPath, CursorSecret: testSecret})
	if err != nil {
		t.Fatal(err)
	}
	if advanced, err := poller.PollOnce(context.Background()); err == nil || advanced || !strings.Contains(err.Error(), "endpoint changed") {
		t.Fatalf("moving view accepted: %v %v", advanced, err)
	}
	if poller.cursor.NextBlock != 10 || len(store.Events()) != 0 {
		t.Fatal("moving view altered in-memory state")
	}
	for _, path := range []string{statePath, cursorPath} {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatalf("moving view wrote %s: %v", path, err)
		}
	}
	if poller.WithMarketRead(func() { t.Error("moving view became readable") }) {
		t.Fatal("moving view marked ready")
	}
}

func TestEVMPollRejectsCursorAnchorChangedAfterRecoveryCheck(t *testing.T) {
	var previousReads atomic.Int32
	rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var call struct {
			Method string            `json:"method"`
			Params []json.RawMessage `json:"params"`
			ID     any               `json:"id"`
		}
		if err := json.NewDecoder(r.Body).Decode(&call); err != nil {
			t.Error(err)
			return
		}
		var result any
		switch call.Method {
		case "eth_chainId":
			result = "0x1917"
		case "eth_blockNumber":
			result = "0xd"
		case "eth_getBlockByNumber":
			var number string
			_ = json.Unmarshal(call.Params[0], &number)
			hash := fmt.Sprintf("0x%064x", 11)
			if number == "0xa" {
				hash = fmt.Sprintf("0x%064x", 10)
				if previousReads.Add(1) > 1 {
					hash = fmt.Sprintf("0x%064x", 110)
				}
			}
			result = evmBlock{Number: number, Hash: hash, Timestamp: "0x1"}
		case "eth_getLogs":
			result = []evmLog{}
		default:
			t.Errorf("unexpected method %s", call.Method)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": call.ID, "result": result})
	}))
	defer rpc.Close()
	dir := t.TempDir()
	statePath, cursorPath := filepath.Join(dir, "state.json"), filepath.Join(dir, "cursor.json")
	store, err := OpenStore(statePath, testSecret)
	if err != nil {
		t.Fatal(err)
	}
	poller, err := NewEVMPoller(store, EVMPollerConfig{RPCURL: rpc.URL, Factory: "0x00000000000000000000000000000000000000f1", StartBlock: 10, Confirmations: 2, CursorPath: cursorPath, CursorSecret: testSecret})
	if err != nil {
		t.Fatal(err)
	}
	poller.cursor.NextBlock, poller.cursor.LastBlockHash = 11, fmt.Sprintf("0x%064x", 10)
	if advanced, err := poller.PollOnce(context.Background()); err == nil || advanced || !strings.Contains(err.Error(), "cursor anchor changed") {
		t.Fatalf("moving cursor accepted: %v %v", advanced, err)
	}
	if poller.cursor.NextBlock != 11 || len(store.Events()) != 0 {
		t.Fatal("moving cursor altered state")
	}
	for _, path := range []string{statePath, cursorPath} {
		if _, err := os.Stat(path); !os.IsNotExist(err) {
			t.Fatalf("moving cursor wrote %s: %v", path, err)
		}
	}
}

func TestPendingRewindResumesAfterProcessRestart(t *testing.T) {
	for _, alreadyRewound := range []bool{false, true} {
		t.Run(fmt.Sprintf("eventsRewound=%v", alreadyRewound), func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "state.json")
			store, err := OpenStore(path, testSecret)
			if err != nil {
				t.Fatal(err)
			}
			first, second := fixture(1, "pool-created"), fixture(2, "sync")
			if _, err := store.AppendBatch([]Event{first, second}); err != nil {
				t.Fatal(err)
			}
			cfg := EVMPollerConfig{RPCURL: "http://unused.invalid", Factory: "0x00000000000000000000000000000000000000f1", StartBlock: 100, CursorPath: filepath.Join(dir, "cursor.json"), CursorSecret: testSecret}
			poller, err := NewEVMPoller(store, cfg)
			if err != nil {
				t.Fatal(err)
			}
			poller.cursor.NextBlock = 103
			poller.cursor.LastBlockHash = second.BlockHash
			poller.cursor.Pools = []poolIdentity{{Address: first.Pool, Token0: first.Token0, Token1: first.Token1, CreatedBlock: first.BlockNumber}}
			poller.cursor.PendingRewind = &rewindIntent{From: 102, AnchorHash: first.BlockHash}
			if err := poller.persistCursor(); err != nil {
				t.Fatal(err)
			}
			if alreadyRewound {
				if err := store.Rewind(102); err != nil {
					t.Fatal(err)
				}
			}
			reopened, err := OpenStore(path, testSecret)
			if err != nil {
				t.Fatal(err)
			}
			restarted, err := NewEVMPoller(reopened, cfg)
			if err != nil {
				t.Fatal(err)
			}
			if len(reopened.Events()) != 1 || restarted.cursor.NextBlock != 102 || restarted.cursor.LastBlockHash != first.BlockHash || restarted.cursor.PendingRewind != nil {
				t.Fatalf("incomplete resumed rewind: %#v %#v", restarted.cursor, reopened.Events())
			}
			if _, err := NewEVMPoller(reopened, cfg); err != nil {
				t.Fatalf("second reopen: %v", err)
			}
		})
	}
}

func TestReorgMovingObservationDoesNotRewind(t *testing.T) {
	dir := t.TempDir()
	store, err := OpenStore(filepath.Join(dir, "state.json"), testSecret)
	if err != nil {
		t.Fatal(err)
	}
	var calls atomic.Uint32
	rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hash := fmt.Sprintf("0x%064x", calls.Add(1)+10)
		_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": "ynx-dex", "result": evmBlock{Number: "0x4", Hash: hash}})
	}))
	defer rpc.Close()
	poller := &EVMPoller{store: store, cfg: EVMPollerConfig{RPCURL: rpc.URL, Client: rpc.Client(), StartBlock: 1, CursorPath: filepath.Join(dir, "cursor.json"), CursorSecret: testSecret}, cursor: pollCursor{NextBlock: 5, LastBlockHash: fmt.Sprintf("0x%064x", 1)}}
	if err := poller.recoverReorg(context.Background()); err == nil || !strings.Contains(err.Error(), "changed during reorg") {
		t.Fatalf("moving observation accepted: %v", err)
	}
	if poller.cursor.NextBlock != 5 || poller.cursor.LastBlockHash != fmt.Sprintf("0x%064x", 1) {
		t.Fatal("cursor changed on inconsistent observation")
	}
	if _, err := os.Stat(poller.cfg.CursorPath); !os.IsNotExist(err) {
		t.Fatalf("unexpected cursor write: %v", err)
	}
}

func TestEVMPollerRejectsWrongChainAndUnsafeConfig(t *testing.T) {
	store, _ := OpenStore(filepath.Join(t.TempDir(), "state.json"), testSecret)
	if _, err := NewEVMPoller(store, EVMPollerConfig{RPCURL: "http://rpc", Factory: "bad", StartBlock: 1, CursorPath: "x", CursorSecret: testSecret}); err == nil {
		t.Fatal("bad factory accepted")
	}
	rpc := httptest.NewServer(http.HandlerFunc(func(response http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(response).Encode(map[string]any{"jsonrpc": "2.0", "id": "ynx-dex", "result": "0x1"})
	}))
	defer rpc.Close()
	poller, err := NewEVMPoller(store, EVMPollerConfig{RPCURL: rpc.URL, Factory: "0x0000000000000000000000000000000000000001", StartBlock: 1, CursorPath: filepath.Join(t.TempDir(), "cursor.json"), CursorSecret: testSecret})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = poller.PollOnce(context.Background()); err == nil || !strings.Contains(err.Error(), "chain identity") {
		t.Fatalf("wrong chain accepted: %v", err)
	}
}

func abiUint(value uint64) string { return fmt.Sprintf("%064x", value) }
func abiWordAddress(address string) string {
	return strings.Repeat("0", 24) + strings.TrimPrefix(address, "0x")
}
func abiAddress(address string) string { return "0x" + abiWordAddress(address) }
