package indexer

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

type summaryTransport struct{ payloads map[string][]byte }

func (t summaryTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	body, ok := t.payloads[req.URL.Path]
	code := http.StatusOK
	if !ok {
		code, body = http.StatusNotFound, []byte("not found")
	}
	return &http.Response{StatusCode: code, Header: make(http.Header), Body: io.NopCloser(bytes.NewReader(body)), Request: req}, nil
}

func summaryFixture(t testing.TB, count int) (Database, chain.Block, Status, summaryTransport) {
	t.Helper()
	old := chain.Block{Height: 1, Hash: "one", Time: time.Unix(1, 0).UTC()}
	db := Database{Version: 2, Network: "YNX Testnet", ChainID: 6423, NativeSymbol: "YNXT", SourceRPCURL: "https://synthetic.invalid", LastSourceHeight: 2, LastIndexedHeight: 1, LastBlockHash: "one", Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{}}
	for i := 0; i < count; i++ {
		tx := chain.Transaction{Hash: fmt.Sprintf("old-%06d", i), BlockNum: 1, BlockHash: "one", From: "Alice", To: "Bob"}
		old.Transactions = append(old.Transactions, tx)
		db.Transactions[tx.Hash] = tx
	}
	db.Blocks["1"] = old
	newBlock := overlayBlock(2, "two", "one", "new-a", "new-b", "new-c", "new-d")
	status := mergedStoreStatus(2)
	status.EarliestBlockHeight = 1
	status.EarliestBlockHash = "one"
	status.LatestBlockHash = "two"
	payloads := map[string][]byte{}
	for path, v := range map[string]any{"/status": status, "/blocks/1": old, "/blocks/2": newBlock} {
		payload, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		payloads[path] = payload
	}
	return db, old, status, summaryTransport{payloads: payloads}
}

func summaryIndexer(store *Store, transport summaryTransport) *Indexer {
	client := NewClient("https://synthetic.invalid")
	client.httpClient.Transport = transport
	return &Indexer{cfg: Config{RPCURL: "https://synthetic.invalid", MaxReorgDepth: 128, MaxBlocksPerRun: 250}, client: client, store: store}
}

func checkSummaryResult(t testing.TB, got SyncResult, history int) {
	t.Helper()
	if got.SourceHeight != 2 || got.SourceEarliestHeight != 1 || got.ResumeFromHeight != 2 || got.NewBlocksThisRun != 1 || got.LastIndexedHeight != 2 || got.IndexedBlockCount != 2 || got.IndexedTxCount != history+4 || got.NativeSymbol != "YNXT" || got.TruthfulStatus != "local-indexer" || got.RecoveryMode != "none" {
		t.Fatalf("unexpected result: %+v", got)
	}
}

func TestSyncSummaryOriginalStoreAndColdReplay(t *testing.T) {
	for _, mode := range []string{"journal", "wal"} {
		t.Run(mode, func(t *testing.T) {
			db, old, _, transport := summaryFixture(t, 3)
			path := filepath.Join(t.TempDir(), "checkpoint.json")
			store := NewStore(path)
			if mode == "journal" {
				if err := store.Save(db); err != nil {
					t.Fatal(err)
				}
			} else {
				if _, err := store.UpsertBlock("https://synthetic.invalid", mergedStoreStatus(1), old); err != nil {
					t.Fatal(err)
				}
			}
			index := summaryIndexer(store, transport)
			got, err := index.SyncOnce(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			checkSummaryResult(t, got, 3)
			live, err := store.Load()
			if err != nil {
				t.Fatal(err)
			}
			cold, err := NewStore(path).Load()
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(live, cold) {
				t.Fatal("cold replay differs")
			}
		})
	}
}

func TestSyncSummaryConcurrentReaders(t *testing.T) {
	db, _, _, transport := summaryFixture(t, 16)
	store := NewStore("")
	store.db, store.loaded = db, true
	index := summaryIndexer(store, transport)
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			for j := 0; j < 20; j++ {
				if _, err := store.Load(); err != nil {
					t.Errorf("load: %v", err)
					return
				}
			}
		}()
	}
	close(start)
	got, err := index.SyncOnce(context.Background())
	wg.Wait()
	if err != nil {
		t.Fatal(err)
	}
	checkSummaryResult(t, got, 16)
}

// Same fixed input and original SyncOnce/Store path in both revisions. The
// mock transport and path-less Store exclude networking and disk durability.
func BenchmarkSyncSummaryStorePath(b *testing.B) {
	for _, n := range []int{128, 1024} {
		b.Run(fmt.Sprintf("history-%d", n), func(b *testing.B) {
			db, _, _, transport := summaryFixture(b, n)
			store := NewStore("")
			store.loaded = true
			store.checkpointEvery = int(^uint(0) >> 1)
			index := summaryIndexer(store, transport)
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				store.db = db
				if _, err := index.SyncOnce(context.Background()); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
