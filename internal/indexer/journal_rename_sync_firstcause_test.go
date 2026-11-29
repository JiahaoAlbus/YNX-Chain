package indexer

import (
	"bytes"
	"encoding/json"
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

func newCompactionFixture(t *testing.T) (*Store, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "checkpoint.json")
	store := NewStore(path)
	initial := Database{Version: 2, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{}}
	if err := store.Save(initial); err != nil {
		t.Fatal(err)
	}
	// Reach the existing compaction threshold without manufacturing 100,000 files.
	store.journalRecords = storeJournalCompactEvents
	return store, path
}

// Injection replaces only the directory Sync result after real checkpoint
// and journal renames. It does not simulate power loss or actual fsync failure.
func TestJournalCompactionPostRenameSyncFailurePreservesFirstCause(t *testing.T) {
	store, path := newCompactionFixture(t)
	first := errors.New("injected journal directory sync failure")
	calls := 0
	var checkpoint, journal []byte
	store.directorySync = func(dir string) error {
		calls++
		if dir != filepath.Dir(path) {
			t.Fatalf("wrong directory: %q", dir)
		}
		var err error
		checkpoint, err = os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var db Database
		if err := json.Unmarshal(checkpoint, &db); err != nil || db.LastBlockHash != "block-one" || db.JournalSequence != 1 {
			t.Fatalf("checkpoint was not published before journal reset: %q seq=%d err=%v", db.LastBlockHash, db.JournalSequence, err)
		}
		journal, err = os.ReadFile(path + ".journal")
		if err != nil || len(journal) != 0 {
			t.Fatalf("new journal not renamed yet: %q %v", journal, err)
		}
		return first
	}
	_, err := store.UpsertBlock("https://rpc.ynx.invalid", mergedStoreStatus(1), mergedStoreBlock(1, "block-one", ""))
	if err != first || calls != 1 {
		t.Fatalf("first=%v calls=%d", err, calls)
	}
	if store.Ready() {
		t.Error("unconfirmed directory sync reported ready")
	}
	if err := store.View(func(Database) error { t.Error("View callback executed"); return nil }); err != first {
		t.Errorf("View first=%v", err)
	}
	if _, err := store.Load(); err != first {
		t.Errorf("Load first=%v", err)
	}
	if ok, err := store.TryView(func(Database) error { t.Error("TryView callback executed"); return nil }); ok || err != first {
		t.Errorf("TryView ready=%v err=%v", ok, err)
	}
	if _, err := store.UpsertBlock("https://rpc.ynx.invalid", mergedStoreStatus(1), mergedStoreBlock(1, "block-one", "")); err != first {
		t.Errorf("Upsert first=%v", err)
	}
	if err := store.Save(Database{}); err != first {
		t.Errorf("Save first=%v", err)
	}
	var wg sync.WaitGroup
	failures := make(chan error, 12)
	for i := 0; i < cap(failures); i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			var err error
			if i%2 == 0 {
				err = store.View(func(Database) error { return errors.New("callback ran") })
			} else {
				err = store.Save(Database{})
			}
			if err != first {
				failures <- errors.New("concurrent first cause changed")
			}
		}(i)
	}
	wg.Wait()
	close(failures)
	for err := range failures {
		t.Error(err)
	}
	server := NewServer(&Indexer{store: store})
	server.lastSyncedAt = time.Now()
	w := httptest.NewRecorder()
	server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/health", nil))
	if w.Code != http.StatusServiceUnavailable {
		t.Errorf("health=%d", w.Code)
	}
	afterCheckpoint, e1 := os.ReadFile(path)
	afterJournal, e2 := os.ReadFile(path + ".journal")
	if e1 != nil || e2 != nil || !bytes.Equal(checkpoint, afterCheckpoint) || !bytes.Equal(journal, afterJournal) || calls != 1 {
		t.Errorf("files changed or sync retried: %v %v calls=%d", e1, e2, calls)
	}
}

func TestJournalCompactionPreRenameFailureDoesNotLatch(t *testing.T) {
	store, path := newCompactionFixture(t)
	tmp := path + ".journal.tmp"
	if err := os.Mkdir(tmp, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tmp, "keep"), []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	calls := 0
	store.directorySync = func(string) error { calls++; return errors.New("unexpected directory sync") }
	_, first := store.UpsertBlock("https://rpc.ynx.invalid", mergedStoreStatus(1), mergedStoreBlock(1, "block-one", ""))
	if first == nil {
		t.Fatal("expected failure before journal rename")
	}
	if calls != 0 || store.cleanupErr != nil {
		t.Fatalf("pre-rename failure latched: calls=%d err=%v", calls, store.cleanupErr)
	}
	db, err := store.Load()
	if err != nil || db.LastBlockHash != "block-one" || !store.Ready() {
		t.Fatalf("recover existing checkpoint+tail: hash=%q ready=%v err=%v", db.LastBlockHash, store.Ready(), err)
	}
	raw, err := os.ReadFile(path + ".journal")
	if err != nil || !bytes.Contains(raw, []byte("block-one")) {
		t.Fatalf("pre-rename journal lost: %q %v", raw, err)
	}
}
