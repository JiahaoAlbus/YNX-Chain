package indexer

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"reflect"
	"sort"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

// Original 3f007 v1 implementation, kept as a differential oracle.
func originalFilteredTransactions(db Database, limit int, after string, include func(chain.Transaction) bool) ([]chain.Transaction, string, error) {
	limit = normalizePageLimit(limit)
	txs := make([]chain.Transaction, 0, len(db.Transactions))
	for _, tx := range db.Transactions {
		if include(tx) {
			txs = append(txs, tx)
		}
	}
	sort.Slice(txs, func(a, b int) bool {
		if txs[a].Timestamp.Equal(txs[b].Timestamp) {
			return txs[a].Hash < txs[b].Hash
		}
		return txs[a].Timestamp.After(txs[b].Timestamp)
	})
	start := 0
	if after != "" {
		found := false
		for index, tx := range txs {
			if tx.Hash == after {
				start = index + 1
				found = true
				break
			}
		}
		if !found {
			return nil, "", fmt.Errorf("transaction cursor position is no longer retained")
		}
	}
	end := min(start+limit, len(txs))
	page := append([]chain.Transaction(nil), txs[start:end]...)
	for i := range page {
		page[i] = cloneTransactionForRead(page[i])
	}
	next := ""
	if end < len(txs) && len(page) > 0 {
		next = page[len(page)-1].Hash
	}
	return page, next, nil
}

func TestBoundedTransactionPageMatchesOriginal(t *testing.T) {
	random := rand.New(rand.NewSource(77321))
	limits := []int{-1, 1, 2, 5, 25, 100, 101}
	accounts := []string{"Alice", "alice", "other"}
	for iteration := 0; iteration < 700; iteration++ {
		db := Database{Transactions: map[string]chain.Transaction{}}
		count := random.Intn(250)
		for i := 0; i < count; i++ {
			hash := fmt.Sprintf("tx-%04d", i)
			db.Transactions[hash] = chain.Transaction{Hash: hash, From: accounts[random.Intn(len(accounts))], To: accounts[random.Intn(len(accounts))], Sponsor: accounts[random.Intn(len(accounts))], Timestamp: time.Unix(int64(random.Intn(20)), 0).UTC(), Amount: int64(i)}
		}
		// A noncanonical map key must retain the original generic algorithm.
		if iteration%5 == 0 {
			db.Transactions["noncanonical-key"] = chain.Transaction{Hash: "different-hash", From: "Alice", Timestamp: time.Unix(42, 0)}
		}
		after := ""
		switch random.Intn(4) {
		case 0:
			after = "missing"
		case 1:
			if count > 0 {
				after = fmt.Sprintf("tx-%04d", random.Intn(count))
			}
		case 2:
			if iteration%5 == 0 {
				after = "different-hash"
			}
		}
		limit := limits[random.Intn(len(limits))]
		account := accounts[random.Intn(len(accounts))]
		include := func(tx chain.Transaction) bool {
			return tx.From == account || tx.To == account || tx.Sponsor == account
		}
		want, wantNext, wantErr := originalFilteredTransactions(db, limit, after, include)
		calls := 0
		_, _, _ = filteredTransactionsPage(db, limit, after, func(tx chain.Transaction) bool { calls++; return include(tx) })
		got, gotNext, gotErr := boundedTransactionPage(db, limit, after, &account)
		errText := func(e error) string {
			if e == nil {
				return ""
			}
			return e.Error()
		}
		if calls != len(db.Transactions) || !reflect.DeepEqual(got, want) || gotNext != wantNext || errText(gotErr) != errText(wantErr) {
			t.Fatalf("iteration=%d calls=%d len=%d limit=%d after=%q got=%v/%q/%v want=%v/%q/%v", iteration, calls, len(db.Transactions), limit, after, got, gotNext, gotErr, want, wantNext, wantErr)
		}
		want, wantNext, wantErr = originalFilteredTransactions(db, limit, after, func(chain.Transaction) bool { return true })
		got, gotNext, gotErr = boundedTransactionPage(db, limit, after, nil)
		if !reflect.DeepEqual(got, want) || gotNext != wantNext || errText(gotErr) != errText(wantErr) {
			t.Fatalf("all feed iteration=%d after=%q got=%v/%q/%v want=%v/%q/%v", iteration, after, got, gotNext, gotErr, want, wantNext, wantErr)
		}
	}
}

func TestTransactionPageDuplicateHashFallback(t *testing.T) {
	tm := time.Unix(1, 0)
	db := Database{Transactions: map[string]chain.Transaction{"first": {Hash: "duplicate", From: "Alice", Amount: 1, Timestamp: tm}, "second": {Hash: "duplicate", From: "Alice", Amount: 2, Timestamp: tm}, "third": {Hash: "z", From: "Alice", Amount: 3, Timestamp: tm}}}
	for iteration := 0; iteration < 50; iteration++ {
		calls := 0
		_, _, _ = filteredTransactionsPage(db, 1, "duplicate", func(chain.Transaction) bool { calls++; return true })
		page, next, err := boundedTransactionPage(db, 1, "duplicate", nil)
		if err != nil || calls != 3 || len(page) != 1 || page[0].Hash != "duplicate" || (page[0].Amount != 1 && page[0].Amount != 2) || next != "duplicate" {
			t.Fatalf("duplicate semantics: page=%+v next=%q calls=%d err=%v", page, next, calls, err)
		}
	}
}

func TestTransactionPageHTTPContinuationBoundedSelection(t *testing.T) {
	db := Database{Version: 2, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{}}
	for i := 0; i < 7; i++ {
		hash := fmt.Sprintf("tx-%02d", i)
		db.Transactions[hash] = chain.Transaction{Hash: hash, From: "Alice", Timestamp: time.Unix(int64(i/2), 0).UTC()}
	}
	store := NewStore(filepath.Join(t.TempDir(), "index.json"))
	if err := store.Save(db); err != nil {
		t.Fatal(err)
	}
	server, err := NewServerWithBuildAndCursorKey(&Indexer{store: store}, buildinfo.Info{}, bytes.Repeat([]byte("k"), 32))
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/txs", "/accounts/Alice/activity"} {
		t.Run(path, func(t *testing.T) {
			cursor := ""
			got := []string{}
			for {
				route := path + "?limit=2"
				if cursor != "" {
					route += "&cursor=" + url.QueryEscape(cursor)
				}
				w := httptest.NewRecorder()
				server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, route, nil))
				var page struct {
					Transactions []chain.Transaction `json:"transactions"`
					NextCursor   string              `json:"nextCursor"`
				}
				if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil {
					t.Fatal(err)
				}
				if w.Code != 200 {
					t.Fatalf("%s status=%d body=%s", route, w.Code, w.Body.String())
				}
				for _, tx := range page.Transactions {
					got = append(got, tx.Hash)
				}
				if page.NextCursor == "" {
					break
				}
				if cursor == page.NextCursor {
					t.Fatal("non advancing cursor")
				}
				cursor = page.NextCursor
			}
			want := []string{"tx-06", "tx-04", "tx-05", "tx-02", "tx-03", "tx-00", "tx-01"}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("got=%v want=%v", got, want)
			}
		})
	}
}

func BenchmarkTransactionPageLongHistory(b *testing.B) {
	db := Database{Transactions: make(map[string]chain.Transaction, 25000)}
	for i := 0; i < 25000; i++ {
		hash := fmt.Sprintf("tx-%08d", i)
		from := "other"
		if i%1000 == 0 {
			from = "Alice"
		}
		db.Transactions[hash] = chain.Transaction{Hash: hash, From: from, Timestamp: time.Unix(int64(i/5), 0).UTC()}
	}
	all := func(chain.Transaction) bool { return true }
	sparse := func(tx chain.Transaction) bool { return tx.From == "Alice" }
	account := "Alice"
	for _, tc := range []struct {
		name string
		run  func() error
	}{
		{"all-legacy", func() error { _, _, err := originalFilteredTransactions(db, 25, "", all); return err }},
		{"all-bounded", func() error { _, _, err := boundedTransactionPage(db, 25, "", nil); return err }},
		{"sparse-legacy", func() error { _, _, err := originalFilteredTransactions(db, 25, "", sparse); return err }},
		{"sparse-bounded", func() error { _, _, err := boundedTransactionPage(db, 25, "", &account); return err }},
	} {
		b.Run(tc.name, func(b *testing.B) {
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				if err := tc.run(); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}

func TestBoundedTransactionPageMonotonicFallsBack(t *testing.T) {
	now := time.Now()
	if now == now.Round(0) {
		t.Skip("platform time source has no monotonic component")
	}
	db := Database{Transactions: map[string]chain.Transaction{
		"a": {Hash: "a", Timestamp: now},
		"b": {Hash: "b", Timestamp: now.Round(0)},
		"c": {Hash: "c", Timestamp: now.Add(time.Second)},
	}}
	for _, after := range []string{"", "a", "b", "missing"} {
		want, wantNext, wantErr := originalFilteredTransactions(db, 1, after, func(chain.Transaction) bool { return true })
		got, gotNext, gotErr := boundedTransactionPage(db, 1, after, nil)
		errorText := func(e error) string {
			if e == nil {
				return ""
			}
			return e.Error()
		}
		if !reflect.DeepEqual(got, want) || gotNext != wantNext || errorText(gotErr) != errorText(wantErr) {
			t.Fatalf("after=%q got=%+v/%q/%v want=%+v/%q/%v", after, got, gotNext, gotErr, want, wantNext, wantErr)
		}
	}
}

func TestBoundedTransactionPageEmptyHashNext(t *testing.T) {
	db := Database{Transactions: map[string]chain.Transaction{
		"":      {Hash: "", Timestamp: time.Unix(2, 0)},
		"older": {Hash: "older", Timestamp: time.Unix(1, 0)},
	}}
	page, next, err := boundedTransactionPage(db, 1, "", nil)
	if err != nil || len(page) != 1 || page[0].Hash != "" || next != "" {
		t.Fatalf("page=%+v next=%q err=%v", page, next, err)
	}
}

func TestTransactionPageMalformedMemoryActualHTTP(t *testing.T) {
	db := Database{Version: 2, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{
		"first":  {Hash: "duplicate", From: "Alice", Timestamp: time.Unix(3, 0)},
		"middle": {Hash: "middle", From: "Alice", Timestamp: time.Unix(2, 0)},
		"second": {Hash: "duplicate", From: "Alice", Timestamp: time.Unix(1, 0)},
	}}
	store := NewStore(filepath.Join(t.TempDir(), "index.json"))
	if err := store.Save(db); err != nil {
		t.Fatal(err)
	}
	server, err := NewServerWithBuildAndCursorKey(&Indexer{store: store}, buildinfo.Info{}, bytes.Repeat([]byte("k"), 32))
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ path, feed string }{{"/txs", "transactions"}, {"/accounts/Alice/activity", fmt.Sprintf("account-transactions-exact-v1:%x", sha256.Sum256([]byte("Alice")))}} {
		t.Run(tc.path, func(t *testing.T) {
			cursor, err := server.cursor.encode(tc.feed, "duplicate")
			if err != nil {
				t.Fatal(err)
			}
			w := httptest.NewRecorder()
			server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, tc.path+"?limit=1&cursor="+url.QueryEscape(cursor), nil))
			var page struct {
				Transactions []chain.Transaction `json:"transactions"`
				NextCursor   string              `json:"nextCursor"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil {
				t.Fatal(err)
			}
			if w.Code != 200 || len(page.Transactions) != 1 || page.Transactions[0].Hash != "middle" || page.NextCursor == "" {
				t.Fatalf("status=%d page=%+v", w.Code, page)
			}
			after, err := server.cursor.decode(page.NextCursor, tc.feed)
			if err != nil || after != "middle" {
				t.Fatalf("after=%q err=%v", after, err)
			}
		})
	}
}

func TestBoundedTransactionEmptyAndFilteredCursor(t *testing.T) {
	account := "Alice"
	for _, db := range []Database{{Transactions: nil}, {Transactions: map[string]chain.Transaction{}}} {
		got, next, err := boundedTransactionPage(db, 1, "", &account)
		if err != nil || got != nil || next != "" {
			t.Fatalf("empty page=%+v next=%q err=%v", got, next, err)
		}
	}
	db := Database{Transactions: map[string]chain.Transaction{"excluded": {Hash: "excluded", From: "other"}}}
	page, next, err := boundedTransactionPage(db, 1, "excluded", &account)
	if err == nil || err.Error() != "transaction cursor position is no longer retained" || page != nil || next != "" {
		t.Fatalf("filtered cursor: page=%+v next=%q err=%v", page, next, err)
	}
}
