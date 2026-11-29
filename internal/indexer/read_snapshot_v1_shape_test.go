package indexer

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

func TestV1ReadSnapshotRetainsOriginalTopicShape(t *testing.T) {
	tx := chain.Transaction{Hash: "tx-1", BlockNum: 1, BlockHash: "b1", Logs: []chain.EVMLog{{Topics: []string{}}}}
	db := Database{Version: 2, ChainID: 6423, NativeSymbol: "YNXT", LastIndexedHeight: 1, LastSourceHeight: 1, LastBlockHash: "b1", Blocks: map[string]chain.Block{"1": {Height: 1, Hash: "b1", Transactions: []chain.Transaction{tx}}}, Transactions: map[string]chain.Transaction{"tx-1": tx}}
	for _, source := range []string{"live-save", "existing-checkpoint"} {
		t.Run(source, func(t *testing.T) {
			store := NewStore("")
			want := `"topics":null`
			var original []byte
			var path string
			if source == "live-save" {
				if err := store.Save(db); err != nil {
					t.Fatal(err)
				}
			} else {
				path = filepath.Join(t.TempDir(), "checkpoint.json")
				var err error
				original, err = json.Marshal(db)
				if err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, original, 0o600); err != nil {
					t.Fatal(err)
				}
				store = NewStore(path)
				want = `"topics":[]`
			}
			server := NewServer(&Indexer{store: store})
			for _, path := range []string{"/blocks/latest?limit=1", "/blocks/1", "/txs/tx-1"} {
				w := httptest.NewRecorder()
				server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
				if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), want) {
					t.Fatalf("%s: status=%d body=%s, want %s", path, w.Code, w.Body.String(), want)
				}
			}
			if path != "" {
				after, err := os.ReadFile(path)
				if err != nil || !bytes.Equal(after, original) {
					t.Fatalf("checkpoint changed: %v", err)
				}
			}
		})
	}
}
