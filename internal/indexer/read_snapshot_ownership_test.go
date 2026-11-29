package indexer

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

func TestReadPageResultsOwnNestedSlices(t *testing.T) {
	tx := chain.Transaction{Hash: "tx-1", BlockNum: 1, BlockHash: "b1", LotFlows: []chain.LotFlow{{LotID: "original"}}, Logs: []chain.EVMLog{{Topics: []string{"original"}}}}
	block := chain.Block{Height: 1, Hash: "b1", Transactions: []chain.Transaction{tx}}
	db := Database{LastIndexedHeight: 1, Blocks: map[string]chain.Block{"1": block}, Transactions: map[string]chain.Transaction{"tx-1": tx}}
	blocks, _, err := LatestBlocksPage(db, 1, "")
	if err != nil {
		t.Fatal(err)
	}
	transactions, _, err := LatestTransactionsPage(db, 1, "")
	if err != nil {
		t.Fatal(err)
	}
	blocks[0].Transactions[0].LotFlows[0].LotID = "page-mutated"
	blocks[0].Transactions[0].Logs[0].Topics[0] = "page-mutated"
	transactions[0].LotFlows[0].LotID = "tx-mutated"
	transactions[0].Logs[0].Topics[0] = "tx-mutated"
	if got := db.Blocks["1"].Transactions[0]; got.LotFlows[0].LotID != "original" || got.Logs[0].Topics[0] != "original" {
		t.Fatalf("block page changed source: %+v", got)
	}
	if got := db.Transactions["tx-1"]; got.LotFlows[0].LotID != "original" || got.Logs[0].Topics[0] != "original" {
		t.Fatalf("transaction page changed source: %+v", got)
	}
}

func TestReadCloneTransactionPreservesEmptyAndNilSlices(t *testing.T) {
	for _, tx := range []chain.Transaction{
		{},
		{LotFlows: []chain.LotFlow{}, Logs: []chain.EVMLog{}},
		{LotFlows: []chain.LotFlow{{LotID: "x"}}, Logs: []chain.EVMLog{{Topics: []string{}}, {Topics: nil}}},
	} {
		if got := cloneTransactionForRead(tx); !reflect.DeepEqual(tx, got) {
			t.Fatalf("clone changed nil/empty: input=%#v output=%#v", tx, got)
		}
	}
}

type pauseJSONWriter struct {
	*httptest.ResponseRecorder
	headerReady   chan struct{}
	continueWrite chan struct{}
}

func (w *pauseJSONWriter) WriteHeader(status int) {
	close(w.headerReady)
	<-w.continueWrite
	w.ResponseRecorder.WriteHeader(status)
}

// A controlled mutation between lookup and JSON serialization demonstrates
// whether nested output still aliases the Store after its read lock is gone.
// It does not claim that the public View API is safe against mutation. The
// temporary Store is changed under its own exclusive lock so this control
// remains meaningful even if the public View API later becomes detached.
func TestHTTPReadsDetachNestedSlicesBeforeReleasingStoreLock(t *testing.T) {
	for _, route := range []string{"/blocks/latest?limit=1", "/blocks/1", "/txs/tx-1"} {
		t.Run(route, func(t *testing.T) {
			tx := chain.Transaction{Hash: "tx-1", BlockNum: 1, BlockHash: "b1", Logs: []chain.EVMLog{{Topics: []string{"original"}}}}
			store := NewStore("")
			if err := store.Save(Database{Version: 2, ChainID: 6423, NativeSymbol: "YNXT", LastIndexedHeight: 1, LastSourceHeight: 1, LastBlockHash: "b1", Blocks: map[string]chain.Block{"1": {Height: 1, Hash: "b1", Transactions: []chain.Transaction{tx}}}, Transactions: map[string]chain.Transaction{"tx-1": tx}}); err != nil {
				t.Fatal(err)
			}
			server := NewServer(&Indexer{store: store})
			w := &pauseJSONWriter{ResponseRecorder: httptest.NewRecorder(), headerReady: make(chan struct{}), continueWrite: make(chan struct{})}
			done := make(chan struct{})
			go func() {
				defer close(done)
				server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, route, nil))
			}()
			<-w.headerReady
			store.mu.Lock()
			var observed string
			if strings.HasPrefix(route, "/txs/") {
				v := store.db.Transactions["tx-1"]
				v.Logs[0].Topics[0] = "changed"
				observed = store.db.Transactions["tx-1"].Logs[0].Topics[0]
			} else {
				v := store.db.Blocks["1"]
				v.Transactions[0].Logs[0].Topics[0] = "changed"
				observed = store.db.Blocks["1"].Transactions[0].Logs[0].Topics[0]
			}
			store.mu.Unlock()
			close(w.continueWrite)
			<-done
			if observed != "changed" {
				t.Fatalf("control failed to change Store source: %q", observed)
			}
			if w.Code != http.StatusOK {
				t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
			}
			var payload any
			if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil {
				t.Fatal(err)
			}
			if strings.Contains(w.Body.String(), `"changed"`) || !strings.Contains(w.Body.String(), `"original"`) {
				t.Fatalf("response observed later mutation: %s", w.Body.String())
			}
		})
	}
}
