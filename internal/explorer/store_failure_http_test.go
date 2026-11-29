package explorer

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
	"github.com/JiahaoAlbus/YNX-Chain/internal/indexer"
)

// Both HTTP handlers are real; the unreadable checkpoint is a local synthetic
// failure. This does not attest a deployed source or cross-process recovery.
func TestExplorerActualIndexerStoreUnavailable(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "private-checkpoint.json")
	if err := os.WriteFile(path, []byte("{synthetic private data"), 0600); err != nil {
		t.Fatal(err)
	}
	idx, err := indexer.New(indexer.Config{RPCURL: "http://127.0.0.1:1", StorePath: path})
	if err != nil {
		t.Fatal(err)
	}
	src, err := indexer.NewServerWithBuildAndCursorKey(idx, buildinfo.Info{}, bytes.Repeat([]byte("k"), 32))
	if err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(src.Handler())
	defer upstream.Close()
	svc, err := New(Config{RPCURL: "http://127.0.0.1:1", IndexerURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	handler := NewServer(svc).Handler()
	for _, path := range []string{"/api/blocks/latest", "/api/txs", "/api/accounts/Alice/activity"} {
		t.Run(path, func(t *testing.T) {
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
			var body map[string]any
			if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if w.Code != http.StatusServiceUnavailable || body["code"] != "store_unavailable" || w.Header().Get("Retry-After") != "1" || strings.Contains(w.Body.String(), dir) || strings.Contains(w.Body.String(), "private") {
				t.Fatalf("status=%d body=%s retry=%q", w.Code, w.Body.String(), w.Header().Get("Retry-After"))
			}
		})
	}
}
