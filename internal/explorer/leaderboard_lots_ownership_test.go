package explorer

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

// Synthetic loopback source, actual Service cache and Explorer HTTP handler.
func TestLeaderboardReturnedLotsCannotPolluteHTTPCache(t *testing.T) {
	var calls atomic.Int32
	rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"accounts":[{"address":"synthetic","balance":7,"lots":{"lot-a":7}}],"total":1,"ranking":"liquid-ynxt-balance-descending","truthfulStatus":"authoritative-public-ledger-account-ranking"}`)
	}))
	defer rpc.Close()
	index := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { http.Error(w, "unused", 500) }))
	defer index.Close()
	svc, err := New(Config{RPCURL: rpc.URL, IndexerURL: index.URL})
	if err != nil {
		t.Fatal(err)
	}
	first, err := svc.AccountLeaderboard(context.Background(), 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(first.Accounts) != 1 || first.Accounts[0].Lots["lot-a"] != 7 {
		t.Fatalf("initial=%+v", first)
	}
	first.Accounts[0].Lots["lot-a"] = 99
	server := httptest.NewServer(NewServer(svc).Handler())
	defer server.Close()
	resp, err := http.Get(server.URL + "/api/accounts?limit=10")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var got AccountLeaderboard
	if err := json.NewDecoder(resp.Body).Decode(&got); err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusOK || len(got.Accounts) != 1 || got.Accounts[0].Lots["lot-a"] != 7 || calls.Load() != 1 {
		t.Fatalf("cached HTTP status=%d page=%+v sourceCalls=%d", resp.StatusCode, got, calls.Load())
	}
}

func TestLeaderboardLotsOwnershipShapesAndInputAliases(t *testing.T) {
	shared := map[string]int64{"lot": 8}
	input := AccountLeaderboard{Accounts: []chain.Account{
		{Address: "one", Lots: shared}, {Address: "two", Lots: shared}, {Address: "nil", Lots: nil}, {Address: "empty", Lots: map[string]int64{}},
	}, Ranking: "synthetic", Total: 4}
	svc := &Service{}
	svc.leaderboardMu.Lock()
	svc.cacheLeaderboard(input, 4)
	svc.leaderboardMu.Unlock()
	shared["lot"] = 99
	input.Accounts[3].Lots["new"] = 2
	first, err := svc.AccountLeaderboard(context.Background(), 4)
	if err != nil {
		t.Fatal(err)
	}
	if first.Accounts[0].Lots["lot"] != 8 || first.Accounts[1].Lots["lot"] != 8 || first.Accounts[2].Lots != nil || first.Accounts[3].Lots == nil || len(first.Accounts[3].Lots) != 0 {
		t.Fatalf("cache borrowed input maps: %+v", first.Accounts)
	}
	first.Accounts[0].Lots["lot"] = 42
	if first.Accounts[1].Lots["lot"] != 8 {
		t.Fatal("accounts share returned map")
	}
	next, err := svc.AccountLeaderboard(context.Background(), 4)
	if err != nil {
		t.Fatal(err)
	}
	if next.Accounts[0].Lots["lot"] != 8 || next.Accounts[1].Lots["lot"] != 8 {
		t.Fatalf("returned map changed cache: %+v", next.Accounts)
	}
	w := httptest.NewRecorder()
	NewServer(svc).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/accounts?limit=4", nil))
	var body struct {
		Accounts []struct {
			Lots json.RawMessage `json:"lots"`
		} `json:"accounts"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if w.Code != 200 || len(body.Accounts) != 4 || string(body.Accounts[2].Lots) != "null" || string(body.Accounts[3].Lots) != "{}" {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
	for _, input := range []AccountLeaderboard{{Accounts: nil}, {Accounts: []chain.Account{}}} {
		page := leaderboardPage(input, 25)
		if page.Accounts != nil {
			t.Fatalf("empty accounts changed nil: %#v", page.Accounts)
		}
		raw, err := json.Marshal(page)
		if err != nil {
			t.Fatal(err)
		}
		var result map[string]json.RawMessage
		if err := json.Unmarshal(raw, &result); err != nil {
			t.Fatal(err)
		}
		if string(result["accounts"]) != "null" {
			t.Fatalf("empty accounts wire=%s", raw)
		}
	}
}

func TestLeaderboardFallbackLotsCannotPolluteHTTPCache(t *testing.T) {
	var listCalls, detailCalls, indexCalls atomic.Int32
	rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/accounts":
			listCalls.Add(1)
			http.Error(w, "synthetic list unavailable", http.StatusMethodNotAllowed)
		case "/accounts/Alice":
			detailCalls.Add(1)
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"account":{"address":"Alice","balance":7,"lots":{"alice-lot":7}}}`)
		case "/accounts/Bob":
			detailCalls.Add(1)
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"account":{"address":"Bob","balance":9,"lots":{"bob-lot":9}}}`)
		default:
			http.Error(w, "unexpected", 404)
		}
	}))
	defer rpc.Close()
	index := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		indexCalls.Add(1)
		if r.URL.Path != "/txs" {
			http.Error(w, "unexpected", 404)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"transactions":[{"hash":"synthetic","from":"Alice","to":"Bob"}],"cursorVersion":1}`)
	}))
	defer index.Close()
	svc, err := New(Config{RPCURL: rpc.URL, IndexerURL: index.URL})
	if err != nil {
		t.Fatal(err)
	}
	first, err := svc.AccountLeaderboard(context.Background(), 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(first.Accounts) != 2 || first.Accounts[0].Address != "Bob" || first.Accounts[1].Address != "Alice" || first.TruthfulStatus != "observed-indexed-participant-account-ranking" {
		t.Fatalf("fallback ranking=%+v", first)
	}
	first.Accounts[0].Lots["bob-lot"] = 999
	w := httptest.NewRecorder()
	NewServer(svc).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/accounts?limit=10", nil))
	var got AccountLeaderboard
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if w.Code != 200 || len(got.Accounts) != 2 || got.Accounts[0].Address != "Bob" || got.Accounts[0].Lots["bob-lot"] != 9 || !got.CheckedAt.Equal(first.CheckedAt) || got.TruthfulStatus != first.TruthfulStatus || listCalls.Load() != 1 || detailCalls.Load() != 2 || indexCalls.Load() != 1 {
		t.Fatalf("status=%d cached=%+v calls=%d/%d/%d", w.Code, got, listCalls.Load(), detailCalls.Load(), indexCalls.Load())
	}
}

// The original version is not run concurrently here: a real Go map race can
// terminate the process. The repaired version must isolate returned maps.
func TestLeaderboardReturnedLotsConcurrentWithHTTPEncoding(t *testing.T) {
	rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"accounts":[{"address":"synthetic","balance":7,"lots":{"lot-a":7}}],"total":1,"ranking":"liquid-ynxt-balance-descending","truthfulStatus":"authoritative-public-ledger-account-ranking"}`)
	}))
	defer rpc.Close()
	index := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { http.Error(w, "unused", 500) }))
	defer index.Close()
	svc, err := New(Config{RPCURL: rpc.URL, IndexerURL: index.URL})
	if err != nil {
		t.Fatal(err)
	}
	first, err := svc.AccountLeaderboard(context.Background(), 10)
	if err != nil {
		t.Fatal(err)
	}
	handler := NewServer(svc).Handler()
	start := make(chan struct{})
	var workers sync.WaitGroup
	failures := make(chan string, 1)
	workers.Add(2)
	go func() {
		defer workers.Done()
		<-start
		for i := 0; i < 1000; i++ {
			first.Accounts[0].Lots["lot-a"] = int64(i)
		}
	}()
	go func() {
		defer workers.Done()
		<-start
		for i := 0; i < 100; i++ {
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/accounts?limit=10", nil))
			var got AccountLeaderboard
			if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || w.Code != 200 || len(got.Accounts) != 1 || got.Accounts[0].Lots["lot-a"] != 7 {
				failures <- fmt.Sprintf("status=%d body=%s err=%v", w.Code, w.Body.String(), err)
				return
			}
		}
	}()
	close(start)
	workers.Wait()
	close(failures)
	for failure := range failures {
		t.Error(failure)
	}
}
