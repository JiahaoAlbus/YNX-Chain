package indexer

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

func TestStoreSyncSummaryUsesCurrentMapLengthsAndSurvivesLaterWrite(t *testing.T) {
	path := filepath.Join(t.TempDir(), "checkpoint.json")
	store := NewStore(path)
	// Save historically accepts a noncanonical map. The summary must use the
	// actual map sizes, not a guessed height or count of the input batch.
	db := Database{Version: 2, LastIndexedHeight: 1, LastBlockHash: "one", Blocks: map[string]chain.Block{
		"1": overlayBlock(1, "one", ""), "99": overlayBlock(99, "other", ""),
	}, Transactions: map[string]chain.Transaction{"orphan": {Hash: "orphan"}}}
	if err := store.Save(db); err != nil {
		t.Fatal(err)
	}
	first, err := store.upsertBlocksForSync("source", mergedStoreStatus(2), []chain.Block{overlayBlock(2, "two", "one", "a")})
	if err != nil {
		t.Fatal(err)
	}
	if first.lastIndexedHeight != 2 || first.indexedBlockCount != 3 || first.indexedTxCount != 2 {
		t.Fatalf("first=%+v", first)
	}
	done := make(chan error, 1)
	go func() {
		_, err := store.UpsertBlock("source", mergedStoreStatus(3), overlayBlock(3, "three", "two", "b"))
		done <- err
	}()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if first.lastIndexedHeight != 2 || first.indexedBlockCount != 3 || first.indexedTxCount != 2 {
		t.Fatalf("summary changed after later write: %+v", first)
	}
	live, err := store.Load()
	if err != nil {
		t.Fatal(err)
	}
	if live.LastIndexedHeight != 3 || len(live.Blocks) != 4 || len(live.Transactions) != 3 {
		t.Fatalf("live=%+v", live)
	}
}

func TestStoreSyncSummaryEmptyBatchPreservesReadyAndStatus(t *testing.T) {
	store := NewStore("")
	store.db = Database{Version: 2, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{}}
	store.loaded = true
	store.journalMode = true
	store.ready.Store(false)
	status := mergedStoreStatus(7)
	got, err := store.upsertBlocksForSync("source", status, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got != (storeUpsertSummary{}) || store.Ready() {
		t.Fatalf("summary=%+v ready=%v", got, store.Ready())
	}
	db, err := store.Load()
	if err != nil {
		t.Fatal(err)
	}
	if db.SourceRPCURL != "source" || db.LastSourceHeight != 7 || db.NativeSymbol != "YNXT" || !store.loaded || store.Ready() {
		t.Fatalf("empty batch status/ready: %+v ready=%v", db, store.Ready())
	}
}

func TestStoreSyncSummaryEmptyBatchRetainsOriginalWALCleanup(t *testing.T) {
	for _, mode := range []string{"public", "sync"} {
		t.Run(mode, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "checkpoint.json")
			store := NewStore(path)
			if err := store.Save(Database{Version: 2, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{}}); err != nil {
				t.Fatal(err)
			}
			before, err := os.ReadFile(path + ".journal")
			if err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path+".wal", []byte("stale synthetic tail"), 0600); err != nil {
				t.Fatal(err)
			}
			store.ready.Store(false)
			status := mergedStoreStatus(7)
			if mode == "public" {
				got, err := store.UpsertBlocks("source", status, nil)
				if err != nil || got.SourceRPCURL != "source" || got.LastSourceHeight != 7 {
					t.Fatalf("public result=%+v err=%v", got, err)
				}
			} else {
				got, err := store.upsertBlocksForSync("source", status, nil)
				if err != nil || got != (storeUpsertSummary{}) {
					t.Fatalf("sync result=%+v err=%v", got, err)
				}
			}
			if _, err := os.Stat(path + ".wal"); !os.IsNotExist(err) {
				t.Fatalf("original WAL cleanup was not performed: %v", err)
			}
			after, err := os.ReadFile(path + ".journal")
			if err != nil || string(after) != string(before) || store.Ready() {
				t.Fatalf("journal/ready changed unexpectedly: %v ready=%v", err, store.Ready())
			}
		})
	}
}

func TestStoreSyncSummaryFailuresDoNotPublishResult(t *testing.T) {
	t.Run("pre-write", func(t *testing.T) {
		dir := t.TempDir()
		path := filepath.Join(dir, "checkpoint.json")
		store := NewStore(path)
		if err := store.Save(Database{Version: 2, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{}}); err != nil {
			t.Fatal(err)
		}
		blocked := filepath.Join(dir, "blocked")
		if err := os.Mkdir(blocked, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(blocked, "keep"), []byte("keep"), 0600); err != nil {
			t.Fatal(err)
		}
		store.walPath = blocked
		summary, err := store.upsertBlocksForSync("source", mergedStoreStatus(1), []chain.Block{overlayBlock(1, "one", "")})
		if err == nil || summary != (storeUpsertSummary{}) {
			t.Fatalf("summary=%+v err=%v", summary, err)
		}
		var typed *observedSyncStoreError
		if errors.As(err, &typed) || store.observedFailure.Load() != nil {
			t.Fatalf("pre-write error was classified as latched: %v", err)
		}
	})
	t.Run("latched-journal-create", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "checkpoint.json")
		store := NewStore(path)
		if err := store.Save(Database{Version: 2, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{}}); err != nil {
			t.Fatal(err)
		}
		if err := os.Remove(path + ".journal"); err != nil {
			t.Fatal(err)
		}
		first := errors.New("synthetic directory sync failure")
		store.directorySync = func(string) error { return first }
		summary, err := store.upsertBlocksForSync("source", mergedStoreStatus(1), []chain.Block{overlayBlock(1, "one", "")})
		var typed *observedSyncStoreError
		if summary != (storeUpsertSummary{}) || !errors.As(err, &typed) || typed.cause != first || store.Ready() {
			t.Fatalf("summary=%+v err=%v ready=%v", summary, err, store.Ready())
		}
		before, readErr := os.ReadFile(path + ".journal")
		if readErr != nil {
			t.Fatal(readErr)
		}
		summary, err = store.upsertBlocksForSync("source", mergedStoreStatus(1), nil)
		if summary != (storeUpsertSummary{}) || !errors.As(err, &typed) || typed.cause != first {
			t.Fatalf("retry summary=%+v err=%v", summary, err)
		}
		after, readErr := os.ReadFile(path + ".journal")
		if readErr != nil || string(after) != string(before) {
			t.Fatalf("journal changed: %v", readErr)
		}
	})
	t.Run("compaction", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "checkpoint.json")
		store := NewStore(path)
		if err := store.Save(Database{Version: 2, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{}}); err != nil {
			t.Fatal(err)
		}
		store.journalRecords = storeJournalCompactEvents - 1
		first := errors.New("synthetic checkpoint sync failure")
		store.snapshotDirectorySync = func(string) error { return first }
		summary, err := store.upsertBlocksForSync("source", mergedStoreStatus(1), []chain.Block{overlayBlock(1, "one", "")})
		var typed *observedSyncStoreError
		if summary != (storeUpsertSummary{}) || !errors.As(err, &typed) || typed.cause != first || store.Ready() {
			t.Fatalf("summary=%+v err=%v ready=%v", summary, err, store.Ready())
		}
	})
}
