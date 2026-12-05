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

func TestExplorerNumericSearchPreservesIndexerFailure(t *testing.T) {
	checkpoint := filepath.Join(t.TempDir(), "fixture-checkpoint.json")
	if err := os.WriteFile(checkpoint, []byte("{invalid fixture"), 0600); err != nil {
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
	request := func(query string, status int, code string, retry string) {
		t.Helper()
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/api/search?q="+query, nil))
		var body map[string]any
		err := json.Unmarshal(recorder.Body.Bytes(), &body)
		if err != nil || recorder.Code != status || recorder.Header().Get("Retry-After") != retry ||
			(code != "" && body["code"] != code) || bytes.Contains(recorder.Body.Bytes(), []byte(checkpoint)) {
			t.Fatalf("query=%s status=%d retry=%q body=%s err=%v", query, recorder.Code, recorder.Header().Get("Retry-After"), recorder.Body.Bytes(), err)
		}
		if status == http.StatusOK && (body["type"] != "block" || body["path"] != "/api/blocks/8") {
			t.Fatalf("wrong block search result: %s", recorder.Body.Bytes())
		}
	}
	request("7", http.StatusServiceUnavailable, "store_unavailable", "1")
	const readable = `{"version":2,"chainId":6423,"nativeSymbol":"YNXT","lastIndexedHeight":8,"lastSourceHeight":8,"lastBlockHash":"fixture-block","blocks":{"8":{"height":8,"hash":"fixture-block"}},"transactions":{}}`
	if err := os.WriteFile(checkpoint, []byte(readable), 0600); err != nil {
		t.Fatal(err)
	}
	request("7", http.StatusNotFound, "search_not_found", "")
	request("8", http.StatusOK, "", "")
	upstream.Close()
	request("8", http.StatusBadGateway, "indexer_unavailable", "")
}
