package indexer

import (
	"bytes"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

// The injected failure replaces only the directory Sync result. File writes,
// file Sync/Close, and file creation or removal are the real operations.
// It is not a power-loss or real filesystem I/O failure test.
func TestDirectorySyncAfterVisibleChangePreservesFirstCause(t *testing.T) {
	for _, mode := range []string{"first-journal", "first-wal", "remove-wal"} {
		t.Run(mode, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "checkpoint.json")
			store := NewStore(path)
			if mode != "first-wal" {
				if err := store.Save(Database{Version: 2, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{}}); err != nil {
					t.Fatal(err)
				}
			}
			target := path + ".wal"
			if mode == "first-journal" {
				target = path + ".journal"
				if err := os.Remove(target); err != nil {
					t.Fatal(err)
				}
			}
			if mode == "remove-wal" {
				if err := os.WriteFile(target, []byte("old WAL bytes"), 0600); err != nil {
					t.Fatal(err)
				}
			}
			journalBefore, journalBeforeErr := os.ReadFile(path + ".journal")
			first := errors.New("injected directory sync failure")
			called := 0
			var visible []byte
			store.directorySync = func(dir string) error {
				called++
				if dir != filepath.Dir(path) {
					t.Fatalf("wrong directory %q", dir)
				}
				data, err := os.ReadFile(target)
				if mode == "remove-wal" {
					if !os.IsNotExist(err) {
						t.Fatalf("WAL was not actually removed: %v", err)
					}
				} else {
					if err != nil || len(data) == 0 || !bytes.Contains(data, []byte("block-one")) {
						t.Fatalf("record not visible before sync: %q %v", data, err)
					}
					visible = append([]byte(nil), data...)
				}
				return first
			}
			block := mergedStoreBlock(1, "block-one", "")
			_, err := store.UpsertBlock("https://rpc.ynx.invalid", mergedStoreStatus(1), block)
			if err != first || called != 1 {
				t.Fatalf("first=%v syncs=%d", err, called)
			}
			if store.Ready() {
				t.Error("unknown directory durability reported ready")
			}
			if err := store.View(func(Database) error { t.Error("View callback ran"); return nil }); err != first {
				t.Errorf("View lost first cause: %v", err)
			}
			if _, err := store.Load(); err != first {
				t.Errorf("Load lost first cause: %v", err)
			}
			if ready, err := store.TryView(func(Database) error { t.Error("TryView callback ran"); return nil }); ready || err != first {
				t.Errorf("TryView ready=%v err=%v", ready, err)
			}
			if _, err := store.UpsertBlock("https://rpc.ynx.invalid", mergedStoreStatus(1), block); err != first {
				t.Errorf("Upsert lost first cause: %v", err)
			}
			if _, err := store.RecordSourceStatus("https://rpc.ynx.invalid", mergedStoreStatus(1)); err != first {
				t.Errorf("RecordSourceStatus lost first cause: %v", err)
			}
			if _, _, _, err := store.RollbackTo(1); err != first {
				t.Errorf("Rollback lost first cause: %v", err)
			}
			if err := store.Save(Database{}); err != first {
				t.Errorf("Save lost first cause: %v", err)
			}
			var group sync.WaitGroup
			failures := make(chan error, 12)
			for i := 0; i < cap(failures); i++ {
				group.Add(1)
				go func(i int) {
					defer group.Done()
					var err error
					if i%2 == 0 {
						err = store.View(func(Database) error { return errors.New("callback must not run") })
					} else {
						err = store.Save(Database{})
					}
					if err != first {
						failures <- errors.New("concurrent operation lost first cause")
					}
				}(i)
			}
			group.Wait()
			close(failures)
			for err := range failures {
				t.Error(err)
			}
			server := NewServer(&Indexer{store: store})
			server.lastSyncedAt = time.Now()
			w := httptest.NewRecorder()
			server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/health", nil))
			if w.Code != http.StatusServiceUnavailable {
				t.Errorf("health = %d, body %s", w.Code, w.Body.String())
			}
			if called != 1 {
				t.Errorf("sync retried %d times", called)
			}
			if mode != "remove-wal" {
				after, err := os.ReadFile(target)
				if err != nil || !bytes.Equal(after, visible) {
					t.Errorf("record changed after error: %v", err)
				}
			} else {
				after, err := os.ReadFile(path + ".journal")
				if err != nil || journalBeforeErr != nil || !bytes.Equal(after, journalBefore) {
					t.Errorf("journal changed before blocked batch: %v", err)
				}
			}
		})
	}
}

func TestDirectorySyncNormalCreateAndAbsentWAL(t *testing.T) {
	path := filepath.Join(t.TempDir(), "checkpoint.json")
	store := NewStore(path)
	if err := store.Save(Database{Version: 2, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{}}); err != nil {
		t.Fatal(err)
	}
	// An absent WAL is not a deletion and must not cause a directory sync.
	calls := 0
	store.directorySync = func(string) error { calls++; return nil }
	if _, err := store.UpsertBlock("https://rpc.ynx.invalid", mergedStoreStatus(1), mergedStoreBlock(1, "block-one", "")); err != nil {
		t.Fatal(err)
	}
	if calls != 0 || !store.Ready() {
		t.Fatalf("syncs=%d ready=%v", calls, store.Ready())
	}
	got, err := NewStore(path).Load()
	if err != nil || got.LastBlockHash != "block-one" {
		t.Fatalf("normal cold replay: %q %v", got.LastBlockHash, err)
	}
}

func TestDirectorySyncPreWriteFailureDoesNotLatch(t *testing.T) {
	path := filepath.Join(t.TempDir(), "checkpoint.json")
	store := NewStore(path)
	calls := 0
	store.directorySync = func(string) error { calls++; return errors.New("unexpected sync") }
	if _, err := store.UpsertBlock("https://rpc.ynx.invalid", mergedStoreStatus(1), chain.Block{Height: 1}); err == nil {
		t.Fatal("missing hash accepted")
	}
	if calls != 0 || store.cleanupErr != nil {
		t.Fatalf("pre-write failure latched: calls=%d cause=%v", calls, store.cleanupErr)
	}
	if _, err := store.Load(); err != nil {
		t.Fatalf("pre-write failure poisoned Store: %v", err)
	}
}
