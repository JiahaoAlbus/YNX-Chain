package indexer

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

func TestPaginationSeparatesStoreAndCursorErrors(t *testing.T) {
	routes := []struct{ path, feed, missing string }{
		{"/blocks/latest", "blocks", "99"},
		{"/txs", "transactions", "missing-transaction"},
		{"/accounts/Alice/activity", fmt.Sprintf("account-transactions-exact-v1:%x", sha256.Sum256([]byte("Alice"))), "missing-transaction"},
	}
	makeServer := func(store *Store) *Server {
		srv, err := NewServerWithBuildAndCursorKey(&Indexer{store: store}, buildinfo.Info{}, bytes.Repeat([]byte("k"), 32))
		if err != nil {
			t.Fatal(err)
		}
		return srv
	}
	check := func(srv *Server, route string, status int, code, hidden string) {
		t.Helper()
		response := httptest.NewRecorder()
		srv.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, route, nil))
		var got publicError
		if err := json.Unmarshal(response.Body.Bytes(), &got); err != nil {
			t.Fatal(err)
		}
		if response.Code != status || got.Code != code || (hidden != "" && strings.Contains(response.Body.String(), hidden)) {
			t.Errorf("%s: status=%d code=%q body=%s", route, response.Code, got.Code, response.Body.String())
		}
		want := "The canonical index is temporarily unavailable."
		if code == "invalid_cursor" {
			want = "The pagination cursor is invalid or expired."
			if strings.HasPrefix(route, "/accounts/") {
				want = "The pagination cursor is invalid or expired. Restart pagination."
			}
		}
		if got.Message != want {
			t.Errorf("%s: message=%q want=%q", route, got.Message, want)
		}
	}
	for _, tc := range routes {
		t.Run(tc.path, func(t *testing.T) {
			t.Run("cold-corrupt", func(t *testing.T) {
				dir := t.TempDir()
				path := filepath.Join(dir, "private-source.json")
				if err := os.WriteFile(path, []byte("{broken private data"), 0600); err != nil {
					t.Fatal(err)
				}
				srv := makeServer(NewStore(path))
				check(srv, tc.path, http.StatusServiceUnavailable, "store_unavailable", dir)
				cursor, err := srv.cursor.encode(tc.feed, tc.missing)
				if err != nil {
					t.Fatal(err)
				}
				check(srv, tc.path+"?cursor="+url.QueryEscape(cursor), http.StatusServiceUnavailable, "store_unavailable", dir)
				check(srv, tc.path+"?cursor=malformed", http.StatusBadRequest, "invalid_cursor", "")
			})
			t.Run("latched-cleanup", func(t *testing.T) {
				dir := t.TempDir()
				path := filepath.Join(dir, "checkpoint.json")
				store := NewStore(path)
				db := Database{Version: 2, LastIndexedHeight: 1, LastBlockHash: "old", Blocks: map[string]chain.Block{"1": {Height: 1, Hash: "old"}}, Transactions: map[string]chain.Transaction{}}
				if err := store.Save(db); err != nil {
					t.Fatal(err)
				}
				blocked := filepath.Join(dir, "private-blocked")
				if err := os.Mkdir(blocked, 0700); err != nil {
					t.Fatal(err)
				}
				store.journalPath = blocked
				first := store.Save(db)
				if first == nil {
					t.Fatal("expected actual cleanup failure")
				}
				before, err := os.ReadFile(path)
				if err != nil {
					t.Fatal(err)
				}
				srv := makeServer(store)
				check(srv, tc.path, http.StatusServiceUnavailable, "store_unavailable", dir)
				cursor, err := srv.cursor.encode(tc.feed, tc.missing)
				if err != nil {
					t.Fatal(err)
				}
				check(srv, tc.path+"?cursor="+url.QueryEscape(cursor), http.StatusServiceUnavailable, "store_unavailable", dir)
				if err := store.View(func(Database) error { t.Fatal("callback ran"); return nil }); err != first {
					t.Fatalf("first cause changed: %v", err)
				}
				after, err := os.ReadFile(path)
				if err != nil || !bytes.Equal(before, after) {
					t.Fatalf("checkpoint changed: %v", err)
				}
			})
			t.Run("missing-position", func(t *testing.T) {
				store := NewStore(filepath.Join(t.TempDir(), "checkpoint.json"))
				if err := store.Save(cursorFixtureDatabase()); err != nil {
					t.Fatal(err)
				}
				srv := makeServer(store)
				cursor, err := srv.cursor.encode(tc.feed, tc.missing)
				if err != nil {
					t.Fatal(err)
				}
				check(srv, tc.path+"?cursor="+url.QueryEscape(cursor), http.StatusBadRequest, "invalid_cursor", "")
			})
			t.Run("valid-page", func(t *testing.T) {
				store := NewStore(filepath.Join(t.TempDir(), "checkpoint.json"))
				if err := store.Save(cursorFixtureDatabase()); err != nil {
					t.Fatal(err)
				}
				srv := makeServer(store)
				response := httptest.NewRecorder()
				srv.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, tc.path, nil))
				if response.Code != http.StatusOK {
					t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
				}
			})
		})
	}
}
