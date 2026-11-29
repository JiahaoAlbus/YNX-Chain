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

func TestSaveCleanupFailurePreservesFirstCause(t *testing.T) {
	for _, stage := range []string{"journal", "wal"} {
		t.Run(stage, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "checkpoint.json")
			store := NewStore(path)
			db := func(hash string) Database {
				return Database{Version: 2, LastIndexedHeight: 1, LastBlockHash: hash,
					Blocks:       map[string]chain.Block{"1": {Height: 1, Hash: hash}},
					Transactions: map[string]chain.Transaction{}}
			}
			if err := store.Save(db("old")); err != nil {
				t.Fatal(err)
			}
			server := NewServer(&Indexer{store: store})
			server.lastSyncedAt = time.Now()
			blocked := filepath.Join(dir, "blocked")
			if err := os.Mkdir(blocked, 0700); err != nil {
				t.Fatal(err)
			}
			if stage == "journal" {
				store.journalPath = blocked
			} else {
				if err := os.WriteFile(filepath.Join(blocked, "keep"), []byte("keep"), 0600); err != nil {
					t.Fatal(err)
				}
				store.walPath = blocked
			}
			first := store.Save(db("new"))
			if first == nil {
				t.Fatal("expected cleanup error")
			}
			var pathErr *os.PathError
			var linkErr *os.LinkError
			if !errors.As(first, &pathErr) && !errors.As(first, &linkErr) {
				t.Fatalf("original error: %T %v", first, first)
			}
			raw, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			var disk Database
			if err := json.Unmarshal(raw, &disk); err != nil {
				t.Fatal(err)
			}
			if disk.LastBlockHash != "new" {
				t.Fatalf("checkpoint was not published: %q", disk.LastBlockHash)
			}
			if store.Ready() {
				t.Fatal("cleanup outcome is unknown, must not report ready")
			}
			called := false
			if err := store.View(func(Database) error { called = true; return nil }); err != first || called {
				t.Fatalf("View: err=%v called=%v", err, called)
			}
			if _, err := store.Load(); err != first {
				t.Fatalf("Load first cause = %v", err)
			}
			if ready, err := store.TryView(func(Database) error { called = true; return nil }); ready || err != first || !errors.Is(err, first) || called {
				t.Fatalf("TryView: ready=%v err=%v called=%v", ready, err, called)
			}
			if err := store.Save(db("retry-must-not-write")); err != first {
				t.Fatalf("Save first cause = %v", err)
			}
			if _, err := store.UpsertBlocks("", Status{}, nil); err != first {
				t.Fatalf("Upsert first cause = %v", err)
			}
			if _, err := store.RecordSourceStatus("", Status{}); err != first {
				t.Fatalf("status first cause = %v", err)
			}
			if _, _, _, err := store.RollbackTo(1); err != first {
				t.Fatalf("rollback first cause = %v", err)
			}
			// Each concurrent operation must see the same first error without
			// executing callbacks or starting another write.
			const readers = 24
			failures := make(chan string, readers)
			var done sync.WaitGroup
			for i := 0; i < readers; i++ {
				done.Add(1)
				go func(n int) {
					defer done.Done()
					if n%2 == 0 {
						if err := store.View(func(Database) error { return errors.New("callback executed") }); err != first {
							failures <- "View lost first error"
						}
					} else if err := store.Save(db("concurrent-retry")); err != first {
						failures <- "Save lost first error"
					}
				}(i)
			}
			done.Wait()
			close(failures)
			for failure := range failures {
				t.Error(failure)
			}
			after, err := os.ReadFile(path)
			if err != nil || string(after) != string(raw) {
				t.Fatalf("checkpoint changed after blocked operations: %v", err)
			}
			response := httptest.NewRecorder()
			server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/health", nil))
			if response.Code != http.StatusServiceUnavailable {
				t.Fatalf("health status=%d body=%s", response.Code, response.Body.String())
			}
			var public publicError
			if err := json.Unmarshal(response.Body.Bytes(), &public); err != nil || public.Code != "store_unavailable" || strings.Contains(response.Body.String(), dir) {
				t.Fatalf("health did not safely report store failure: body=%s err=%v", response.Body.String(), err)
			}
			if _, err := summarizeDatabase(store); err != first {
				t.Fatalf("health pre-check race source did not preserve cause: %v", err)
			}
			cold, err := NewStore(path).Load()
			if err != nil || cold.LastBlockHash != "new" {
				t.Fatalf("independent cold read: %q %v", cold.LastBlockHash, err)
			}
			t.Logf("cleanup first cause %T retained; new checkpoint preserved; isolated cold read sees new", first)
		})
	}
}

func TestRollbackCleanupFailurePreservesFirstCause(t *testing.T) {
	for _, stage := range []string{"wal", "journal"} {
		t.Run(stage, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "checkpoint.json")
			store := NewStore(path)
			initial := Database{Version: 2, LastIndexedHeight: 2, LastBlockHash: "two", Blocks: map[string]chain.Block{
				"1": {Height: 1, Hash: "one"}, "2": {Height: 2, Hash: "two", ParentHash: "one"},
			}, Transactions: map[string]chain.Transaction{}}
			if err := store.Save(initial); err != nil {
				t.Fatal(err)
			}
			server := NewServer(&Indexer{store: store})
			server.lastSyncedAt = time.Now()
			blocked := filepath.Join(dir, "blocked")
			if err := os.Mkdir(blocked, 0700); err != nil {
				t.Fatal(err)
			}
			if stage == "wal" {
				if err := os.WriteFile(filepath.Join(blocked, "keep"), []byte("keep"), 0600); err != nil {
					t.Fatal(err)
				}
				store.walPath = blocked
			} else {
				store.journalPath = blocked
			}
			_, _, _, first := store.RollbackTo(1)
			if first == nil {
				t.Fatal("expected post-publication cleanup error")
			}
			var pathErr *os.PathError
			var linkErr *os.LinkError
			if !errors.As(first, &pathErr) && !errors.As(first, &linkErr) {
				t.Fatalf("original error: %T %v", first, first)
			}
			raw, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			var checkpoint Database
			if err := json.Unmarshal(raw, &checkpoint); err != nil {
				t.Fatal(err)
			}
			if checkpoint.LastIndexedHeight != 1 || checkpoint.LastBlockHash != "one" {
				t.Fatalf("checkpoint not published: %+v", checkpoint)
			}
			if store.Ready() {
				t.Fatal("cleanup outcome is unknown, must not report ready")
			}
			if _, err := store.Load(); err != first {
				t.Fatalf("Load first cause = %v", err)
			}
			if ready, err := store.TryView(func(Database) error { return errors.New("callback executed") }); ready || err != first || !errors.Is(err, first) {
				t.Fatalf("TryView: ready=%v first cause=%v", ready, err)
			}
			if err := store.Save(initial); err != first {
				t.Fatalf("Save first cause = %v", err)
			}
			if _, err := store.UpsertBlocks("", Status{}, nil); err != first {
				t.Fatalf("Upsert first cause = %v", err)
			}
			if _, _, _, err := store.RollbackTo(1); err != first {
				t.Fatalf("rollback first cause = %v", err)
			}
			after, err := os.ReadFile(path)
			if err != nil || string(after) != string(raw) {
				t.Fatalf("checkpoint changed after blocked operations: %v", err)
			}
			response := httptest.NewRecorder()
			server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/health", nil))
			if response.Code != http.StatusServiceUnavailable {
				t.Fatalf("health status=%d body=%s", response.Code, response.Body.String())
			}
			var public publicError
			if err := json.Unmarshal(response.Body.Bytes(), &public); err != nil || public.Code != "store_unavailable" || strings.Contains(response.Body.String(), dir) {
				t.Fatalf("health did not safely report store failure: body=%s err=%v", response.Body.String(), err)
			}
			cold, err := NewStore(path).Load()
			if err != nil || cold.LastBlockHash != "one" {
				t.Fatalf("independent cold read: %q %v", cold.LastBlockHash, err)
			}
			t.Logf("rollback cleanup first cause %T retained; checkpoint preserved; isolated cold read sees one", first)
		})
	}
}
