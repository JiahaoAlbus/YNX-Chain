package explorer

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/indexer"
)

func TestExplorerBlocksExpiredActualIndexer(t *testing.T) {
	key := bytes.Repeat([]byte("k"), 32)
	idx, err := indexer.New(indexer.Config{RPCURL: "http://127.0.0.1:1", StorePath: filepath.Join(t.TempDir(), "index.json")})
	if err != nil {
		t.Fatal(err)
	}
	db := indexer.Database{Version: 2, LastIndexedHeight: 1, LastBlockHash: "one", Blocks: map[string]chain.Block{"1": {Height: 1, Hash: "one"}}, Transactions: map[string]chain.Transaction{}}
	if err := idx.Store().Save(db); err != nil {
		t.Fatal(err)
	}
	upstreamHandler, err := indexer.NewServerWithBuildAndCursorKey(idx, buildinfo.Info{}, key)
	if err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(upstreamHandler.Handler())
	defer upstream.Close()
	service, err := New(Config{RPCURL: "http://127.0.0.1:1", IndexerURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	body := []byte(`{"v":1,"f":"blocks","a":"99"}`)
	mac := hmac.New(sha256.New, key)
	_, _ = mac.Write(body)
	cursor := base64.RawURLEncoding.EncodeToString(body) + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	r := httptest.NewRecorder()
	NewServer(service).Handler().ServeHTTP(r, httptest.NewRequest(http.MethodGet, "/api/blocks/latest?cursor="+url.QueryEscape(cursor), nil))
	var result map[string]any
	if err := json.Unmarshal(r.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if r.Code != 400 || result["code"] != "invalid_cursor" || strings.Contains(r.Body.String(), "99") {
		t.Fatalf("status=%d body=%s", r.Code, r.Body.String())
	}
}

func TestExplorerBlockPageErrorWhitelist(t *testing.T) {
	for _, tc := range []struct {
		name         string
		status, want int
		body, code   string
	}{
		{"cursor", 400, 400, `{"code":"invalid_cursor","message":"private"}`, "invalid_cursor"},
		{"store", 503, 503, `{"code":"store_unavailable","message":"private"}`, "store_unavailable"},
		{"capacity", 503, 503, `{"code":"capacity_exhausted","message":"private"}`, "capacity_exhausted"},
		{"rate", 429, 429, `{"code":"rate_limited","message":"private"}`, "rate_limited"},
		{"wrong-status", 400, 502, `{"code":"store_unavailable","message":"private"}`, "indexer_unavailable"},
		{"wrong-cursor-status", 503, 502, `{"code":"invalid_cursor","message":"private"}`, "indexer_unavailable"},
		{"not-block-domain", 503, 502, `{"code":"snapshot_warming","message":"private"}`, "indexer_unavailable"},
		{"unknown", 503, 502, `{"code":"other","message":"private"}`, "indexer_unavailable"},
		{"extra", 503, 502, `{"code":"store_unavailable","message":"private","extra":1}`, "indexer_unavailable"},
		{"duplicate", 503, 502, `{"code":"store_unavailable","code":"store_unavailable","message":"private"}`, "indexer_unavailable"},
		{"trailing", 503, 502, `{"code":"store_unavailable","message":"private"}{}`, "indexer_unavailable"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer upstream.Close()
			service, err := New(Config{RPCURL: "http://127.0.0.1:1", IndexerURL: upstream.URL})
			if err != nil {
				t.Fatal(err)
			}
			w := httptest.NewRecorder()
			NewServer(service).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/blocks/latest?cursor=old", nil))
			var result map[string]any
			if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
			if w.Code != tc.want || result["code"] != tc.code || strings.Contains(w.Body.String(), "private") {
				t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
			}
		})
	}
}
