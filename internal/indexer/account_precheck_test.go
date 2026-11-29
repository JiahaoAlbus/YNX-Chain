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
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

func TestAccountPrecheckMatchesOriginalWithExcludedAnomalies(t *testing.T) {
	random := rand.New(rand.NewSource(13917))
	alice := "Alice"
	include := func(tx chain.Transaction) bool { return tx.From == alice || tx.To == alice || tx.Sponsor == alice }
	for iteration := 0; iteration < 400; iteration++ {
		db := Database{Transactions: map[string]chain.Transaction{}}
		count := random.Intn(120)
		for i := 0; i < count; i++ {
			hash := fmt.Sprintf("tx-%03d", i)
			from := "Bob"
			if i%3 == 0 {
				from = alice
			}
			db.Transactions[hash] = chain.Transaction{Hash: hash, From: from, Timestamp: time.Unix(int64(i), 0)}
		}
		if count > 0 {
			hash := fmt.Sprintf("tx-%03d", random.Intn(count))
			// A malformed excluded row may even duplicate an included hash.
			db.Transactions["bad-excluded"] = chain.Transaction{Hash: hash, From: "Bob", Timestamp: time.Unix(1000, 0)}
			if iteration%2 == 0 {
				db.Transactions["bad-included"] = chain.Transaction{Hash: "included-noncanonical", From: alice, Timestamp: time.Unix(1001, 0)}
			}
		}
		after := ""
		switch random.Intn(4) {
		case 0:
			after = "not-present"
		case 1:
			if count > 0 {
				after = fmt.Sprintf("tx-%03d", random.Intn(count))
			}
		case 2:
			after = "included-noncanonical"
		}
		limit := []int{-1, 1, 2, 25, 100, 101}[random.Intn(6)]
		errText := func(e error) string {
			if e == nil {
				return ""
			}
			return e.Error()
		}
		for _, account := range []*string{&alice, nil} {
			pred := include
			if account == nil {
				pred = func(chain.Transaction) bool { return true }
			}
			want, wantNext, wantErr := originalFilteredTransactions(db, limit, after, pred)
			got, gotNext, gotErr := boundedTransactionPage(db, limit, after, account)
			if !reflect.DeepEqual(got, want) || gotNext != wantNext || errText(gotErr) != errText(wantErr) {
				t.Fatalf("iteration=%d account=%v after=%q got=%v/%q/%v want=%v/%q/%v", iteration, account, after, got, gotNext, gotErr, want, wantNext, wantErr)
			}
		}
	}
}

func TestAccountPrecheckActualHTTPAndDetachedResults(t *testing.T) {
	db := Database{Version: 2, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{
		"shared":  {Hash: "shared", From: "Alice", Timestamp: time.Unix(5, 0), LotFlows: []chain.LotFlow{{LotID: "original"}}, Logs: []chain.EVMLog{{Topics: []string{"original"}}}},
		"alice-b": {Hash: "alice-b", From: "Alice", Timestamp: time.Unix(4, 0)},
		"alice-c": {Hash: "alice-c", From: "Alice", Timestamp: time.Unix(3, 0)},
		"bob-key": {Hash: "shared", From: "Bob", Timestamp: time.Unix(6, 0)},
	}}
	store := NewStore(filepath.Join(t.TempDir(), "index.json"))
	if err := store.Save(db); err != nil {
		t.Fatal(err)
	}
	server, err := NewServerWithBuildAndCursorKey(&Indexer{store: store}, buildinfo.Info{}, bytes.Repeat([]byte("k"), 32))
	if err != nil {
		t.Fatal(err)
	}
	account := "Alice"
	feed := fmt.Sprintf("account-transactions-exact-v1:%x", sha256.Sum256([]byte(account)))
	for _, tc := range []struct {
		path, feed string
		want       []string
	}{{"/accounts/Alice/activity", feed, []string{"shared", "alice-b", "alice-c"}}, {"/txs", "transactions", []string{"shared", "shared", "alice-b", "alice-c"}}} {
		t.Run(tc.path, func(t *testing.T) {
			w := httptest.NewRecorder()
			server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, tc.path+"?limit=25", nil))
			var p struct {
				Transactions []chain.Transaction `json:"transactions"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &p); err != nil {
				t.Fatal(err)
			}
			got := []string{}
			for _, tx := range p.Transactions {
				got = append(got, tx.Hash)
			}
			if w.Code != 200 || !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("status=%d got=%v want=%v", w.Code, got, tc.want)
			}
			cursor, err := server.cursor.encode(tc.feed, "shared")
			if err != nil {
				t.Fatal(err)
			}
			w = httptest.NewRecorder()
			server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, tc.path+"?limit=1&cursor="+url.QueryEscape(cursor), nil))
			p.Transactions = nil
			if err := json.Unmarshal(w.Body.Bytes(), &p); err != nil {
				t.Fatal(err)
			}
			want := "alice-b"
			if tc.path == "/txs" {
				want = "shared"
			}
			if w.Code != 200 || len(p.Transactions) != 1 || p.Transactions[0].Hash != want {
				t.Fatalf("continuation status=%d page=%+v want=%s", w.Code, p, want)
			}
		})
	}
	page, _, err := boundedTransactionPage(db, 1, "", &account)
	if err != nil {
		t.Fatal(err)
	}
	page[0].LotFlows[0].LotID = "mutated"
	page[0].Logs[0].Topics[0] = "mutated"
	if db.Transactions["shared"].LotFlows[0].LotID != "original" || db.Transactions["shared"].Logs[0].Topics[0] != "original" {
		t.Fatal("returned page aliases source")
	}
	empty := "Nobody"
	page, next, err := boundedTransactionPage(db, 25, "", &empty)
	if err != nil || page != nil || next != "" {
		t.Fatalf("empty page=%v next=%q err=%v", page, next, err)
	}
}

func TestAccountPrecheckMonotonicMixed(t *testing.T) {
	now := time.Now()
	if now == now.Round(0) {
		t.Skip("platform time source has no monotonic component")
	}
	account := "Alice"
	included := func(tx chain.Transaction) bool {
		return tx.From == account || tx.To == account || tx.Sponsor == account
	}
	for _, from := range []string{"Alice", "Bob"} {
		db := Database{Transactions: map[string]chain.Transaction{
			"mono": {Hash: "mono", From: from, Timestamp: now},
			"a":    {Hash: "a", From: account, Timestamp: now.Round(0)},
			"b":    {Hash: "b", From: account, Timestamp: now.Round(0).Add(-time.Second)},
		}}
		for _, cursor := range []string{"", "a", "mono", "missing"} {
			want, wantNext, wantErr := originalFilteredTransactions(db, 1, cursor, included)
			got, gotNext, gotErr := boundedTransactionPage(db, 1, cursor, &account)
			errorText := func(err error) string {
				if err == nil {
					return ""
				}
				return err.Error()
			}
			if !reflect.DeepEqual(got, want) || gotNext != wantNext || errorText(gotErr) != errorText(wantErr) {
				t.Fatalf("from=%s cursor=%q got=%+v/%q/%v want=%+v/%q/%v", from, cursor, got, gotNext, gotErr, want, wantNext, wantErr)
			}
		}
	}
}

func BenchmarkAccountPrecheckAnomalies(b *testing.B) {
	base := make(map[string]chain.Transaction, 25002)
	for i := 0; i < 25000; i++ {
		hash := fmt.Sprintf("tx-%08d", i)
		from := "Bob"
		if i%1000 == 0 {
			from = "Alice"
		}
		base[hash] = chain.Transaction{Hash: hash, From: from, Timestamp: time.Unix(int64(i/5), 0)}
	}
	clone := func() map[string]chain.Transaction {
		dst := make(map[string]chain.Transaction, len(base)+1)
		for k, v := range base {
			dst[k] = v
		}
		return dst
	}
	excluded := clone()
	excluded["bad-excluded"] = chain.Transaction{Hash: "different", From: "Bob", Timestamp: time.Unix(1, 0)}
	included := clone()
	included["bad-included"] = chain.Transaction{Hash: "different", From: "Alice", Timestamp: time.Unix(1, 0)}
	account := "Alice"
	for _, tc := range []struct {
		name    string
		db      Database
		account *string
	}{{"excluded-account", Database{Transactions: excluded}, &account}, {"included-account", Database{Transactions: included}, &account}, {"excluded-all-feed", Database{Transactions: excluded}, nil}} {
		b.Run(tc.name, func(b *testing.B) {
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				_, _, err := boundedTransactionPage(tc.db, 25, "", tc.account)
				if err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}

// Real account handler: mutate the synthetic Store only after it releases the
// read lock but before serialization. The returned page must already own its
// nested data, even when another account contains a malformed key.
func TestAccountPrecheckHTTPDetachedAfterView(t *testing.T) {
	db := Database{Version: 2, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{
		"alice":       {Hash: "alice", From: "Alice", Logs: []chain.EVMLog{{Topics: []string{"original"}}}},
		"bad-bob-key": {Hash: "bad-bob-value", From: "Bob"},
	}}
	store := NewStore("")
	if err := store.Save(db); err != nil {
		t.Fatal(err)
	}
	server := NewServer(&Indexer{store: store})
	w := &pauseJSONWriter{ResponseRecorder: httptest.NewRecorder(), headerReady: make(chan struct{}), continueWrite: make(chan struct{})}
	done := make(chan struct{})
	go func() {
		defer close(done)
		server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/accounts/Alice/activity", nil))
	}()
	select {
	case <-w.headerReady:
	case <-time.After(3 * time.Second):
		close(w.continueWrite)
		t.Fatal("handler did not reach response")
	}
	store.mu.Lock()
	v := store.db.Transactions["alice"]
	v.Logs[0].Topics[0] = "changed"
	store.mu.Unlock()
	close(w.continueWrite)
	<-done
	var result struct {
		Transactions []chain.Transaction `json:"transactions"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if w.Code != 200 || len(result.Transactions) != 1 || result.Transactions[0].Logs[0].Topics[0] != "original" {
		t.Fatalf("status=%d result=%+v", w.Code, result)
	}
}

// BenchmarkLegacyAccountPrecheck models the original 2b precheck and its
// unchanged generic fallback. Each benchmark fixture deliberately contains an
// anomaly, so the branch executes the exact pre-change path in the same binary.
func benchmarkLegacyAccountPrecheck(db Database, account *string) ([]chain.Transaction, string, error) {
	include := func(tx chain.Transaction) bool {
		return account == nil || tx.From == *account || tx.To == *account || tx.Sponsor == *account
	}
	for key, tx := range db.Transactions {
		if key != tx.Hash || tx.Timestamp != tx.Timestamp.Round(0) {
			return filteredTransactionsPage(db, 25, "", include)
		}
	}
	return nil, "", fmt.Errorf("benchmark fixture contains no anomalous row")
}

func BenchmarkAccountPrecheckPaired(b *testing.B) {
	base := make(map[string]chain.Transaction, 25002)
	for i := 0; i < 25000; i++ {
		hash := fmt.Sprintf("tx-%08d", i)
		from := "Bob"
		if i%1000 == 0 {
			from = "Alice"
		}
		base[hash] = chain.Transaction{Hash: hash, From: from, Timestamp: time.Unix(int64(i/5), 0)}
	}
	clone := func() map[string]chain.Transaction {
		dst := make(map[string]chain.Transaction, len(base)+1)
		for k, v := range base {
			dst[k] = v
		}
		return dst
	}
	excluded := clone()
	excluded["bad-excluded"] = chain.Transaction{Hash: "different", From: "Bob", Timestamp: time.Unix(1, 0)}
	included := clone()
	included["bad-included"] = chain.Transaction{Hash: "different", From: "Alice", Timestamp: time.Unix(1, 0)}
	account := "Alice"
	for _, tc := range []struct {
		name    string
		db      Database
		account *string
	}{{"excluded-account", Database{Transactions: excluded}, &account}, {"included-account", Database{Transactions: included}, &account}, {"excluded-all-feed", Database{Transactions: excluded}, nil}} {
		b.Run(tc.name, func(b *testing.B) {
			b.Run("original", func(b *testing.B) {
				b.ReportAllocs()
				for i := 0; i < b.N; i++ {
					_, _, err := benchmarkLegacyAccountPrecheck(tc.db, tc.account)
					if err != nil {
						b.Fatal(err)
					}
				}
			})
			b.Run("candidate", func(b *testing.B) {
				b.ReportAllocs()
				for i := 0; i < b.N; i++ {
					_, _, err := boundedTransactionPage(tc.db, 25, "", tc.account)
					if err != nil {
						b.Fatal(err)
					}
				}
			})
		})
	}
}

func TestAccountPrecheckExcludedAnchorAndNoncanonicalMatch(t *testing.T) {
	account := "Alice"
	include := func(tx chain.Transaction) bool {
		return tx.From == account || tx.To == account || tx.Sponsor == account
	}
	for _, tc := range []struct {
		name       string
		db         Database
		wantHash   string
		wantStatus int
	}{
		{"included-at-different-key", Database{Version: 2, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{
			"target":             {Hash: "bob-value", From: "Bob", Timestamp: time.Unix(3, 0)},
			"alice-noncanonical": {Hash: "target", From: account, Timestamp: time.Unix(2, 0)},
			"older":              {Hash: "older", From: account, Timestamp: time.Unix(1, 0)},
		}}, "older", http.StatusOK},
		{"only-excluded-anchor", Database{Version: 2, Blocks: map[string]chain.Block{}, Transactions: map[string]chain.Transaction{
			"target": {Hash: "target", From: "Bob", Timestamp: time.Unix(3, 0)},
			"older":  {Hash: "older", From: account, Timestamp: time.Unix(1, 0)},
		}}, "", http.StatusBadRequest},
	} {
		t.Run(tc.name, func(t *testing.T) {
			want, wantNext, wantErr := filteredTransactionsPage(tc.db, 25, "target", include)
			got, gotNext, gotErr := boundedTransactionPage(tc.db, 25, "target", &account)
			errorText := func(err error) string {
				if err == nil {
					return ""
				}
				return err.Error()
			}
			if !reflect.DeepEqual(got, want) || gotNext != wantNext || errorText(gotErr) != errorText(wantErr) {
				t.Fatalf("oracle got=%+v/%q/%v want=%+v/%q/%v", got, gotNext, gotErr, want, wantNext, wantErr)
			}
			store := NewStore(filepath.Join(t.TempDir(), "index.json"))
			if err := store.Save(tc.db); err != nil {
				t.Fatal(err)
			}
			server, err := NewServerWithBuildAndCursorKey(&Indexer{store: store}, buildinfo.Info{}, bytes.Repeat([]byte("k"), 32))
			if err != nil {
				t.Fatal(err)
			}
			feed := fmt.Sprintf("account-transactions-exact-v1:%x", sha256.Sum256([]byte(account)))
			cursor, err := server.cursor.encode(feed, "target")
			if err != nil {
				t.Fatal(err)
			}
			w := httptest.NewRecorder()
			server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/accounts/Alice/activity?cursor="+url.QueryEscape(cursor), nil))
			if w.Code != tc.wantStatus {
				t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
			}
			if tc.wantStatus == http.StatusBadRequest {
				var failure publicError
				if err := json.Unmarshal(w.Body.Bytes(), &failure); err != nil || failure.Code != "invalid_cursor" {
					t.Fatalf("failure=%+v err=%v", failure, err)
				}
				return
			}
			var page struct {
				Transactions []chain.Transaction `json:"transactions"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &page); err != nil {
				t.Fatal(err)
			}
			if len(page.Transactions) != 1 || page.Transactions[0].Hash != tc.wantHash {
				t.Fatalf("page=%+v", page)
			}
		})
	}
}
