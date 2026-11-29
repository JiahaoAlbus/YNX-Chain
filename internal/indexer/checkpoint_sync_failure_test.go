package indexer

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

func TestCheckpointDirectorySyncFailurePreservesFirstCause(t *testing.T) {
	for _, mode := range []string{"save", "rollback", "journal-compaction", "wal-checkpoint"} {
		t.Run(mode, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "index.json")
			store := NewStore(path)
			initial := Database{Version: 2, ChainID: 6423, NativeSymbol: "YNXT", LastSourceHeight: 2, LastIndexedHeight: 2, LastBlockHash: "two", Blocks: map[string]chain.Block{
				"1": {Height: 1, Hash: "one"}, "2": {Height: 2, Hash: "two", ParentHash: "one"},
			}, Transactions: map[string]chain.Transaction{}}
			if mode != "wal-checkpoint" {
				if err := store.Save(initial); err != nil {
					t.Fatal(err)
				}
			} else {
				store.checkpointEvery = 1
				if _, err := store.Load(); err != nil {
					t.Fatal(err)
				}
			}
			if mode == "journal-compaction" {
				store.journalRecords = storeJournalCompactEvents - 1
			}
			server := NewServer(&Indexer{store: store})
			server.lastSyncedAt = time.Now()
			first := &os.PathError{Op: "sync", Path: dir, Err: errors.New("injected directory sync failure")}
			calls := 0
			var published []byte
			tails := make(map[string][]byte)
			store.snapshotDirectorySync = func(got string) error {
				calls++
				if got != dir {
					t.Fatalf("directory %q", got)
				}
				var err error
				published, err = os.ReadFile(path)
				if err != nil {
					t.Fatalf("checkpoint not present after rename: %v", err)
				}
				var checkpoint Database
				if err := json.Unmarshal(published, &checkpoint); err != nil {
					t.Fatal(err)
				}
				want := "three"
				if mode == "rollback" || mode == "wal-checkpoint" {
					want = "one"
				}
				if checkpoint.LastBlockHash != want {
					t.Fatalf("renamed checkpoint=%q want %q", checkpoint.LastBlockHash, want)
				}
				for _, tail := range []string{store.journalPath, store.walPath} {
					data, err := os.ReadFile(tail)
					if err != nil && !os.IsNotExist(err) {
						t.Fatal(err)
					}
					if err == nil {
						tails[tail] = data
					}
				}
				return first
			}
			var err error
			switch mode {
			case "save":
				initial.LastSourceHeight = 3
				initial.LastIndexedHeight = 3
				initial.LastBlockHash = "three"
				initial.Blocks["3"] = chain.Block{Height: 3, Hash: "three", ParentHash: "two"}
				err = store.Save(initial)
			case "rollback":
				_, _, _, err = store.RollbackTo(1)
			case "journal-compaction":
				_, err = store.UpsertBlock("", Status{Height: 3, ChainID: 6423, NativeCurrencySymbol: "YNXT"}, chain.Block{Height: 3, Hash: "three", ParentHash: "two"})
			case "wal-checkpoint":
				_, err = store.UpsertBlock("", Status{Height: 1, ChainID: 6423, NativeCurrencySymbol: "YNXT"}, chain.Block{Height: 1, Hash: "one"})
			}
			if err != first || calls != 1 {
				t.Fatalf("original failure=%v calls=%d", err, calls)
			}
			if store.Ready() {
				t.Fatal("ambiguous publication reported ready")
			}
			called := false
			if ready, err := store.TryView(func(Database) error { called = true; return nil }); ready || err != first || called {
				t.Fatalf("TryView ready=%v err=%v called=%v", ready, err, called)
			}
			if err := store.View(func(Database) error { called = true; return nil }); err != first || called {
				t.Fatalf("View err=%v called=%v", err, called)
			}
			if _, err := store.Load(); err != first {
				t.Fatalf("Load err=%v", err)
			}
			if err := store.Save(initial); err != first {
				t.Fatalf("Save err=%v", err)
			}
			if _, err := store.UpsertBlocks("", Status{}, nil); err != first {
				t.Fatalf("Upsert err=%v", err)
			}
			if _, _, _, err := store.RollbackTo(1); err != first {
				t.Fatalf("Rollback err=%v", err)
			}
			if _, err := store.RecordSourceStatus("", Status{}); err != first {
				t.Fatalf("status err=%v", err)
			}
			var wg sync.WaitGroup
			failures := make(chan error, 16)
			for i := 0; i < 16; i++ {
				wg.Add(1)
				go func(i int) {
					defer wg.Done()
					var err error
					if i%2 == 0 {
						err = store.View(func(Database) error { return errors.New("callback must not run") })
					} else {
						err = store.Save(initial)
					}
					if err != first {
						failures <- err
					}
				}(i)
			}
			wg.Wait()
			close(failures)
			for err := range failures {
				t.Errorf("concurrent operation lost first cause: %v", err)
			}
			after, err := os.ReadFile(path)
			if err != nil || string(after) != string(published) || calls != 1 {
				t.Fatalf("later operation changed checkpoint: err=%v calls=%d", err, calls)
			}
			for _, tail := range []string{store.journalPath, store.walPath} {
				data, err := os.ReadFile(tail)
				original, existed := tails[tail]
				if existed && (err != nil || string(data) != string(original)) || !existed && !os.IsNotExist(err) {
					t.Fatalf("tail changed: %s, err=%v", tail, err)
				}
			}
			response := httptest.NewRecorder()
			server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/health", nil))
			if response.Code != http.StatusServiceUnavailable || !strings.Contains(response.Body.String(), "store_unavailable") || strings.Contains(response.Body.String(), dir) {
				t.Fatalf("health=%d body=%s", response.Code, response.Body.String())
			}
		})
	}
}

func TestCheckpointPreRenameFailureIsNotLatchedAsPublished(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "index.json")
	store := NewStore(path)
	db := Database{Version: 2, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{}}
	if err := store.Save(db); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(path+".tmp", 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(path+".tmp", "keep"), []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	var calls int
	store.snapshotDirectorySync = func(string) error { calls++; return errors.New("unexpected sync") }
	if err := store.Save(db); err == nil {
		t.Fatal("expected pre-rename failure")
	}
	if calls != 0 || store.cleanupErr != nil {
		t.Fatalf("pre-rename failure latched: calls=%d err=%v", calls, store.cleanupErr)
	}
	after, err := os.ReadFile(path)
	if err != nil || string(before) != string(after) {
		t.Fatalf("original checkpoint changed: %v", err)
	}
}
