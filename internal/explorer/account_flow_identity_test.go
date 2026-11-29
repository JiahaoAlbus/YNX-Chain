package explorer

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/indexer"
)

// Both endpoints are the real local handlers and the index is the real Store;
// the block and account identities are synthetic, not a live chain observation.
func accountFlowTestServer(t *testing.T, txs []chain.Transaction) (*Service, *Server) {
	t.Helper()
	idx, err := indexer.New(indexer.Config{RPCURL: "http://127.0.0.1:1", StorePath: filepath.Join(t.TempDir(), "index.json")})
	if err != nil {
		t.Fatal(err)
	}
	block := chain.Block{Height: 1, Hash: "block-1"}
	db := indexer.Database{Version: 2, ChainID: 6423, NativeSymbol: "YNXT", LastIndexedHeight: 1, LastSourceHeight: 1, LastBlockHash: block.Hash, SourceEarliestHeight: 1, SourceEarliestHash: block.Hash, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{}}
	for i := range txs {
		tx := txs[i]
		tx.BlockNum, tx.BlockHash = 1, block.Hash
		tx.Timestamp = time.Unix(int64(i), 0).UTC()
		block.Transactions = append(block.Transactions, tx)
		db.Transactions[tx.Hash] = tx
	}
	db.Blocks["1"] = block
	if err := idx.Store().Save(db); err != nil {
		t.Fatal(err)
	}
	indexServer, err := indexer.NewServerWithBuildAndCursorKey(idx, buildinfo.Info{}, bytes.Repeat([]byte("k"), 32))
	if err != nil {
		t.Fatal(err)
	}
	indexHTTP := httptest.NewServer(indexServer.Handler())
	t.Cleanup(indexHTTP.Close)
	service, err := New(Config{RPCURL: "http://127.0.0.1:1", IndexerURL: indexHTTP.URL})
	if err != nil {
		t.Fatal(err)
	}
	return service, NewServer(service)
}

func accountFlowRequest(t *testing.T, server *Server, id string, status int) AccountActivity {
	t.Helper()
	w := httptest.NewRecorder()
	server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/accounts/"+url.PathEscape(id)+"/activity", nil))
	if w.Code != status {
		t.Fatalf("%s: status=%d body=%s", id, w.Code, w.Body.String())
	}
	if status != http.StatusOK {
		var body map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if _, ok := body["fundsFlow"]; ok {
			t.Fatalf("overflow exposed partial totals: %s", w.Body.String())
		}
		return AccountActivity{}
	}
	var got AccountActivity
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	return got
}

func TestAccountFlowHTTPPreservesExactHistoricalIdentity(t *testing.T) {
	service, server := accountFlowTestServer(t, []chain.Transaction{
		{Hash: "different-case", From: "Alice", To: "alice", Amount: 10, Fee: 1},
		{Hash: "same-identity", From: "Alice", To: "Alice", Amount: 4, Fee: 2},
		{Hash: "sponsor-only", From: "Bob", To: "Eve", Sponsor: "Alice", Amount: 50, Fee: 7},
		{Hash: "sigma", From: "σ", To: "ς", Amount: 7, Fee: 1},
	})
	alice := accountFlowRequest(t, server, "Alice", http.StatusOK)
	want := FundsFlow{InboundYNXT: 4, OutboundYNXT: 17, NetYNXT: -13, IncomingTxs: 1, OutgoingTxs: 2}
	if len(alice.Transactions) != 3 || alice.Flow != want {
		t.Fatalf("Alice=%+v", alice)
	}
	lower := accountFlowRequest(t, server, "alice", http.StatusOK)
	if lower.Flow != (FundsFlow{InboundYNXT: 10, NetYNXT: 10, IncomingTxs: 1}) {
		t.Fatalf("alice=%+v", lower)
	}
	greek := accountFlowRequest(t, server, "σ", http.StatusOK)
	if greek.Flow != (FundsFlow{OutboundYNXT: 8, NetYNXT: -8, OutgoingTxs: 1}) {
		t.Fatalf("sigma=%+v", greek)
	}
	other := accountFlowRequest(t, server, "ς", http.StatusOK)
	if other.Flow != (FundsFlow{InboundYNXT: 7, NetYNXT: 7, IncomingTxs: 1}) {
		t.Fatalf("final sigma=%+v", other)
	}
	if _, err := service.AccountActivity(context.Background(), "Alice", 25, ""); err != nil {
		t.Fatal(err)
	}
}

func TestAccountFlowHTTPNativeAlias(t *testing.T) {
	const native = "0x1111111111111111111111111111111111111111"
	alias, err := accountaddress.Encode(native)
	if err != nil {
		t.Fatal(err)
	}
	service, server := accountFlowTestServer(t, []chain.Transaction{{Hash: "native", To: native, Amount: 9}})
	got := accountFlowRequest(t, server, alias, http.StatusOK)
	if got.Flow != (FundsFlow{InboundYNXT: 9, NetYNXT: 9, IncomingTxs: 1}) {
		t.Fatalf("alias HTTP=%+v", got)
	}
	direct, err := service.AccountActivity(context.Background(), alias, 25, "")
	if err != nil || direct.Flow != got.Flow {
		t.Fatalf("alias direct=%+v err=%v", direct, err)
	}
}

func TestAccountFlowHTTPOverflow(t *testing.T) {
	const native = "0x1111111111111111111111111111111111111111"
	for name, txs := range map[string][]chain.Transaction{
		"amount-plus-fee": {{Hash: "fee", From: native, Amount: math.MaxInt64, Fee: 1}},
		"accumulation":    {{Hash: "one", To: native, Amount: math.MaxInt64}, {Hash: "two", To: native, Amount: 1}},
		"net":             {{Hash: "in", To: native, Amount: math.MaxInt64}, {Hash: "out", From: native, Amount: -1}},
	} {
		t.Run(name, func(t *testing.T) {
			_, s := accountFlowTestServer(t, txs)
			accountFlowRequest(t, s, native, http.StatusBadGateway)
		})
	}
}

func TestAccountFlowHTTPCursorErrorsPreserveExactSourceCode(t *testing.T) {
	_, server := accountFlowTestServer(t, []chain.Transaction{{Hash: "first", From: "Alice"}, {Hash: "second", To: "Alice"}})
	oldFeed := fmt.Sprintf("account-transactions:%x", sha256.Sum256([]byte("alice")))
	body := []byte(fmt.Sprintf(`{"v":1,"f":%q,"a":"first"}`, oldFeed))
	mac := hmac.New(sha256.New, bytes.Repeat([]byte("k"), 32))
	_, _ = mac.Write(body)
	old := base64.RawURLEncoding.EncodeToString(body) + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	path := "/api/accounts/Alice/activity?cursor=" + url.QueryEscape(old)
	w := httptest.NewRecorder()
	server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
	var response map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusBadRequest || response["code"] != "invalid_cursor" || !strings.Contains(strings.ToLower(fmt.Sprint(response["message"])), "restart") {
		t.Fatalf("old cursor: status=%d body=%s", w.Code, w.Body.String())
	}
}

func TestAccountFlowHTTPDoesNotMisclassifyOtherIndexerFailures(t *testing.T) {
	cases := []struct {
		name              string
		status            int
		contentType, body string
	}{
		{"other-code", 400, "application/json", `{"code":"invalid_address","message":"bad"}`},
		{"wrong-status", 503, "application/json", `{"code":"invalid_cursor","message":"bad"}`},
		{"wrong-type", 400, "text/plain", `{"code":"invalid_cursor","message":"bad"}`},
		{"oversized", 400, "application/json", `{"code":"invalid_cursor","message":"` + strings.Repeat("x", 5000) + `"}`},
		{"extra-field", 400, "application/json", `{"code":"invalid_cursor","message":"bad","extra":1}`},
		{"trailing", 400, "application/json", `{"code":"invalid_cursor","message":"bad"} {}`},
		{"truncated", 400, "application/json", `{"code":"invalid_cursor","message":"bad"`},
		{"duplicate-code", 400, "application/json", `{"code":"invalid_address","code":"invalid_cursor","message":"bad"}`},
		{"null-message", 400, "application/json", `{"code":"invalid_cursor","message":null}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", tc.contentType)
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer upstream.Close()
			service, err := New(Config{RPCURL: "http://127.0.0.1:1", IndexerURL: upstream.URL})
			if err != nil {
				t.Fatal(err)
			}
			w := httptest.NewRecorder()
			NewServer(service).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/accounts/Alice/activity?cursor=bad", nil))
			var response map[string]any
			if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
				t.Fatal(err)
			}
			if w.Code != http.StatusBadGateway || response["code"] != "indexer_unavailable" {
				t.Fatalf("unexpected reclassification: status=%d body=%s", w.Code, w.Body.String())
			}
		})
	}
}

func TestAccountFlowHTTPPreservesLegacyCursorCodeWithoutUpstreamMessage(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"code":"legacy_cursor_expired","message":"private upstream detail"}`))
	}))
	defer upstream.Close()
	service, err := New(Config{RPCURL: "http://127.0.0.1:1", IndexerURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	NewServer(service).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/accounts/Alice/activity?cursor=old", nil))
	var response map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusBadRequest || response["code"] != "legacy_cursor_expired" || strings.Contains(w.Body.String(), "private upstream") || !strings.Contains(strings.ToLower(fmt.Sprint(response["message"])), "restart") {
		t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
	}
}

func TestAccountFlowHTTPRecomputesTotalsFromOriginalRows(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"transactions":[{"hash":"one","from":"Alice","to":"alice","amount":10,"fee":1}],"fundsFlow":{"inboundYnxt":200,"outboundYnxt":300,"netYnxt":-100,"incomingTransactions":7,"outgoingTransactions":8},"contractActivityCount":50}`))
	}))
	defer upstream.Close()
	service, err := New(Config{RPCURL: "http://127.0.0.1:1", IndexerURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	got := accountFlowRequest(t, NewServer(service), "Alice", http.StatusOK)
	if got.Flow != (FundsFlow{OutboundYNXT: 11, NetYNXT: -11, OutgoingTxs: 1}) || got.ContractActions != 0 {
		t.Fatalf("untrusted upstream totals contaminated projection: %+v", got)
	}
}
