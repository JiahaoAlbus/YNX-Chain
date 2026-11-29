package indexer

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

func overlayBlock(height uint64, hash, parent string, hashes ...string) chain.Block {
	block := chain.Block{Height: height, Hash: hash, ParentHash: parent, Time: time.Unix(int64(height), 0).UTC()}
	for _, h := range hashes {
		block.Transactions = append(block.Transactions, chain.Transaction{Hash: h, BlockNum: height, BlockHash: hash, From: "Alice", To: "Bob"})
	}
	return block
}

func TestStoreBatchValidationOrderAndOriginalTail(t *testing.T) {
	for _, mode := range []string{"journal", "wal"} {
		t.Run(mode, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "checkpoint.json")
			store := NewStore(path)
			if mode == "journal" {
				if err := store.Save(Database{Version: 2, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{}}); err != nil {
					t.Fatal(err)
				}
			}
			status := mergedStoreStatus(1)
			if _, err := store.UpsertBlock("https://rpc.invalid", status, overlayBlock(1, "one", "", "old")); err != nil {
				t.Fatal(err)
			}
			tailPath := path + ".wal"
			if mode == "journal" {
				tailPath = path + ".journal"
			}
			before, err := os.ReadFile(tailPath)
			if err != nil {
				t.Fatal(err)
			}
			status.Height = 3
			for _, tc := range []struct {
				name   string
				blocks []chain.Block
				want   string
			}{
				{"historical-conflict-before-later-invalid", []chain.Block{overlayBlock(2, "two", "one", "old"), overlayBlock(3, "three", "two", "")}, "source transaction hash old conflicts"},
				{"batch-conflict-before-later-invalid", []chain.Block{overlayBlock(2, "two", "one", "new"), overlayBlock(3, "three", "two", "new", "")}, "source transaction hash new conflicts"},
				{"same-block-duplicate", []chain.Block{overlayBlock(2, "two", "one", "new", "new")}, "duplicate transaction hash new"},
				{"later-invalid-before-any-write", []chain.Block{overlayBlock(2, "two", "one", "new"), overlayBlock(3, "three", "two", "")}, "without a hash"},
			} {
				t.Run(tc.name, func(t *testing.T) {
					_, err := store.UpsertBlocks("https://rpc.invalid", status, tc.blocks)
					if err == nil || !strings.Contains(err.Error(), tc.want) {
						t.Fatalf("error=%v want %q", err, tc.want)
					}
					after, err := os.ReadFile(tailPath)
					if err != nil || !bytes.Equal(before, after) {
						t.Fatalf("tail changed before validation finished: %v", err)
					}
				})
			}
			input := []chain.Block{overlayBlock(2, "two", "one", "a"), overlayBlock(3, "three", "two", "b")}
			got, err := store.UpsertBlocks("https://rpc.invalid", status, input)
			if err != nil {
				t.Fatal(err)
			}
			input[0].Transactions[0].Hash = "caller-mutated"
			got.Transactions["a"] = chain.Transaction{Hash: "result-mutated"}
			live, err := store.Load()
			if err != nil {
				t.Fatal(err)
			}
			cold, err := NewStore(path).Load()
			if err != nil {
				t.Fatal(err)
			}
			if live.Transactions["a"].Hash != "a" || live.Blocks["2"].Transactions[0].Hash != "a" || !reflect.DeepEqual(live, cold) {
				t.Fatal("caller alias or cold replay changed committed result")
			}
		})
	}
}

// This is a bounded in-memory Store microbenchmark. It excludes filesystem
// syncs and does not represent network throughput or finality.
func BenchmarkIndexerBatchOverlay(b *testing.B) {
	for _, size := range []int{128, 1024} {
		b.Run(fmt.Sprintf("history-%d", size), func(b *testing.B) {
			old := chain.Block{Height: 1, Hash: "one", Time: time.Unix(1, 0).UTC()}
			db := Database{Version: 2, ChainID: 6423, NativeSymbol: "YNXT", LastSourceHeight: 2, LastIndexedHeight: 1, LastBlockHash: "one", Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{}}
			for i := 0; i < size; i++ {
				tx := chain.Transaction{Hash: fmt.Sprintf("old-%06d", i), BlockNum: 1, BlockHash: "one", From: "Alice", To: "Bob"}
				old.Transactions = append(old.Transactions, tx)
				db.Transactions[tx.Hash] = tx
			}
			db.Blocks["1"] = old
			batch := []chain.Block{overlayBlock(2, "two", "one", "new-a", "new-b", "new-c", "new-d")}
			store := NewStore("")
			store.loaded = true
			store.checkpointEvery = int(^uint(0) >> 1)
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				store.db = db
				if _, err := store.UpsertBlocks("https://rpc.invalid", mergedStoreStatus(2), batch); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
