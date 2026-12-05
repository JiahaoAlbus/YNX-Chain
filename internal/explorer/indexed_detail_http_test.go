package explorer

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
	"github.com/JiahaoAlbus/YNX-Chain/internal/indexer"
)

func TestExplorerIndexedDetailsReportActualIndexerState(t *testing.T) {
	checkpoint := filepath.Join(t.TempDir(), "checkpoint.json")
	if err := os.WriteFile(checkpoint, []byte("{unreadable checkpoint"), 0600); err != nil {
		t.Fatal(err)
	}
	idx, err := indexer.New(indexer.Config{RPCURL: "http://127.0.0.1:1", StorePath: checkpoint})
	if err != nil {
		t.Fatal(err)
	}
	src, err := indexer.NewServerWithBuildAndCursorKey(idx, buildinfo.Info{}, bytes.Repeat([]byte("k"), 32))
	if err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(src.Handler())
	defer upstream.Close()
	service, err := New(Config{RPCURL: "http://127.0.0.1:1", IndexerURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	handler := NewServer(service).Handler()
	routes := []struct {
		name, path, notFoundCode string
	}{
		{"block", "/api/blocks/7", "block_not_found"},
		{"transaction", "/api/txs/fixture-tx", "transaction_not_found"},
		{"fee", "/api/fees/fixture-tx", "transaction_not_found"},
	}
	request := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		return w
	}
	assertError := func(t *testing.T, path string, status int, code, retry string) {
		t.Helper()
		w := request(path)
		var body publicError
		err := json.Unmarshal(w.Body.Bytes(), &body)
		if w.Code != status || err != nil || body.Code != code || w.Header().Get("Retry-After") != retry ||
			bytes.Contains(w.Body.Bytes(), []byte(checkpoint)) {
			t.Fatalf("got status=%d retry=%q body=%s, want status=%d code=%s retry=%q",
				w.Code, w.Header().Get("Retry-After"), w.Body.Bytes(), status, code, retry)
		}
	}

	for _, route := range routes {
		t.Run("unavailable/"+route.name, func(t *testing.T) {
			assertError(t, route.path, http.StatusServiceUnavailable, "store_unavailable", "1")
		})
	}
	// Retry against the same handlers after restoring a readable checkpoint.
	const readable = `{
		"version":2,"chainId":6423,"nativeSymbol":"YNXT",
		"lastIndexedHeight":8,"lastSourceHeight":8,"lastBlockHash":"fixture-block",
		"blocks":{"8":{"height":8,"hash":"fixture-block","transactions":[{"hash":"other-tx","blockNumber":8}]}},
		"transactions":{"other-tx":{"hash":"other-tx","blockNumber":8}}
	}`
	if err := os.WriteFile(checkpoint, []byte(readable), 0600); err != nil {
		t.Fatal(err)
	}
	for _, route := range routes {
		t.Run("missing/"+route.name, func(t *testing.T) {
			assertError(t, route.path, http.StatusNotFound, route.notFoundCode, "")
		})
	}
	for _, success := range []struct{ path, field, want string }{
		{"/api/blocks/8", "hash", "fixture-block"},
		{"/api/txs/other-tx", "hash", "other-tx"},
		{"/api/fees/other-tx", "hash", "other-tx"},
	} {
		w := request(success.path)
		var body map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &body); w.Code != http.StatusOK || err != nil || body[success.field] != success.want {
			t.Errorf("%s returned status=%d body=%s", success.path, w.Code, w.Body.Bytes())
		}
	}
	upstream.Close()
	for _, route := range routes {
		t.Run("disconnected/"+route.name, func(t *testing.T) {
			assertError(t, route.path, http.StatusBadGateway, "indexer_unavailable", "")
		})
	}
}
