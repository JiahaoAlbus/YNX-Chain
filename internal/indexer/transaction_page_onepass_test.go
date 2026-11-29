package indexer

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"sort"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

func onePassFixture(count int) Database {
	db := Database{Version: 2, Blocks: map[string]chain.Block{}, Transactions: make(map[string]chain.Transaction, count)}
	for i := 0; i < count; i++ {
		hash := fmt.Sprintf("tx-%08d", i)
		from := "Bob"
		if i%100 == 0 {
			from = "Alice"
		}
		db.Transactions[hash] = chain.Transaction{Hash: hash, From: from, Timestamp: time.Unix(int64(i/5), 0).UTC()}
	}
	return db
}

func TestOnePassActualHandlerMatchesOriginal(t *testing.T) {
	for _, anomaly := range []string{"none", "excluded-key", "included-key", "included-monotonic"} {
		t.Run(anomaly, func(t *testing.T) {
			db := onePassFixture(600)
			switch anomaly {
			case "excluded-key":
				db.Transactions["bad-bob"] = chain.Transaction{Hash: "tx-00000500", From: "Bob", Timestamp: time.Unix(1000, 0)}
			case "included-key":
				db.Transactions["bad-alice"] = chain.Transaction{Hash: "tx-00000500", From: "Alice", Timestamp: time.Unix(1000, 0)}
			case "included-monotonic":
				now := time.Now()
				if now == now.Round(0) {
					t.Skip("platform time source lacks monotonic component")
				}
				db.Transactions["mono"] = chain.Transaction{Hash: "mono", From: "Alice", Timestamp: now}
			}
			store := NewStore("")
			if err := store.Save(db); err != nil {
				t.Fatal(err)
			}
			server, err := NewServerWithBuildCursorKeyAndLimits(&Indexer{store: store}, buildinfo.Info{}, bytes.Repeat([]byte("k"), 32), Limits{MaxRequestsPerSec: 100000})
			if err != nil {
				t.Fatal(err)
			}
			for _, route := range []string{"/txs", "/accounts/Alice/activity"} {
				t.Run(route, func(t *testing.T) {
					include := func(tx chain.Transaction) bool { return true }
					if route != "/txs" {
						include = func(tx chain.Transaction) bool {
							return tx.From == "Alice" || tx.To == "Alice" || tx.Sponsor == "Alice"
						}
					}
					cursor, after := "", ""
					for pageNum := 0; pageNum < 3; pageNum++ {
						want, wantAfter, wantErr := originalFilteredTransactions(db, 2, after, include)
						if wantErr != nil {
							t.Fatal(wantErr)
						}
						path := route + "?limit=2"
						if cursor != "" {
							path += "&cursor=" + url.QueryEscape(cursor)
						}
						w := httptest.NewRecorder()
						server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
						var got struct {
							Transactions []chain.Transaction `json:"transactions"`
							NextCursor   string              `json:"nextCursor"`
						}
						if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
							t.Fatal(err)
						}
						// Wire JSON intentionally normalizes monotonic time. Compare
						// actual encoded transaction values, not in-memory time fields.
						wantJSON, err := json.Marshal(want)
						if err != nil {
							t.Fatal(err)
						}
						gotJSON, err := json.Marshal(got.Transactions)
						if err != nil {
							t.Fatal(err)
						}
						if w.Code != 200 || !reflect.DeepEqual(gotJSON, wantJSON) || (got.NextCursor == "") != (wantAfter == "") {
							t.Fatalf("status=%d got=%s want=%s next=%q wantAfter=%q", w.Code, gotJSON, wantJSON, got.NextCursor, wantAfter)
						}
						if wantAfter == "" {
							break
						}
						cursor, after = got.NextCursor, wantAfter
					}
				})
			}
		})
	}
}

func BenchmarkOnePassActualHandler(b *testing.B) {
	db := onePassFixture(25000)
	store := NewStore("")
	if err := store.Save(db); err != nil {
		b.Fatal(err)
	}
	server, err := NewServerWithBuildCursorKeyAndLimits(&Indexer{store: store}, buildinfo.Info{}, bytes.Repeat([]byte("k"), 32), Limits{MaxRequestsPerSec: 1000000})
	if err != nil {
		b.Fatal(err)
	}
	for _, path := range []string{"/txs?limit=25", "/accounts/Alice/activity?limit=25"} {
		b.Run(path, func(b *testing.B) {
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				w := httptest.NewRecorder()
				server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
				if w.Code != 200 {
					b.Fatalf("status=%d", w.Code)
				}
			}
		})
	}
}

func TestOnePassLateAnomalyDiscardsPartialHeap(t *testing.T) {
	for _, kind := range []string{"key-mismatch", "monotonic"} {
		t.Run(kind, func(t *testing.T) {
			account := "Alice"
			db := onePassFixture(700)
			// All ordered rows below participate in the same production scan;
			// explicitly feed them before the anomaly rather than relying on
			// randomized Go map iteration order.
			scan := transactionPageScan{account: &account, found: true, candidates: make([]chain.Transaction, 0, 3)}
			for _, key := range []string{"tx-00000000", "tx-00000100", "tx-00000200", "tx-00000300"} {
				if !scan.visit(key, db.Transactions[key], 3) {
					t.Fatalf("unexpected fallback for %s", key)
				}
			}
			if len(scan.candidates) != 3 {
				t.Fatalf("expected a populated limit+1 heap, got %d", len(scan.candidates))
			}
			bad := chain.Transaction{Hash: "tx-00000500", From: "Alice", Timestamp: time.Unix(1000, 0)}
			key := "bad-alice"
			if kind == "monotonic" {
				bad.Hash = "mono"
				key = "mono"
				bad.Timestamp = time.Now()
				if bad.Timestamp == bad.Timestamp.Round(0) {
					t.Skip("platform time source lacks monotonic component")
				}
			}
			db.Transactions[key] = bad
			if scan.visit(key, bad, 3) || !scan.invalid {
				t.Fatal("late anomaly did not select fallback")
			}
			got, gotNext, gotErr := scan.result(db, 2)
			want, wantNext, wantErr := originalFilteredTransactions(db, 2, "", func(tx chain.Transaction) bool {
				return tx.From == account || tx.To == account || tx.Sponsor == account
			})
			if !reflect.DeepEqual(got, want) || gotNext != wantNext || fmt.Sprint(gotErr) != fmt.Sprint(wantErr) {
				t.Fatalf("got=%+v/%q/%v want=%+v/%q/%v", got, gotNext, gotErr, want, wantNext, wantErr)
			}
		})
	}
}

// The 1c two-pass selector, reproduced exactly for same-binary comparison.
func originalTwoPassTransactionPage(db Database, limit int, after string, account *string) ([]chain.Transaction, string, error) {
	include := func(tx chain.Transaction) bool {
		return account == nil || tx.From == *account || tx.To == *account || tx.Sponsor == *account
	}
	for key, tx := range db.Transactions {
		if !include(tx) {
			continue
		}
		if key != tx.Hash || tx.Timestamp != tx.Timestamp.Round(0) {
			return filteredTransactionsPage(db, limit, after, include)
		}
	}
	limit = normalizePageLimit(limit)
	anchor, anchorExists := db.Transactions[after]
	found := after == ""
	candidates := make([]chain.Transaction, 0, limit+1)
	for _, tx := range db.Transactions {
		if !include(tx) {
			continue
		}
		if after != "" {
			if tx.Hash == after {
				found = true
				continue
			}
			if !anchorExists || !transactionPageBefore(anchor, tx) {
				continue
			}
		}
		candidates = transactionPageHeapAdd(candidates, tx, limit+1)
	}
	if !found {
		return nil, "", fmt.Errorf("transaction cursor position is no longer retained")
	}
	sort.Slice(candidates, func(i, j int) bool { return transactionPageBefore(candidates[i], candidates[j]) })
	next := ""
	if len(candidates) > limit {
		candidates = candidates[:limit]
		next = candidates[len(candidates)-1].Hash
	}
	page := append([]chain.Transaction(nil), candidates...)
	for i := range page {
		page[i] = cloneTransactionForRead(page[i])
	}
	return page, next, nil
}

func BenchmarkOnePassStorePaired(b *testing.B) {
	db := onePassFixture(25000)
	store := NewStore("")
	if err := store.Save(db); err != nil {
		b.Fatal(err)
	}
	account := "Alice"
	for _, tc := range []struct {
		name    string
		account *string
	}{{"all", nil}, {"account", &account}} {
		b.Run(tc.name, func(b *testing.B) {
			for _, variant := range []struct {
				name string
				run  func(Database, int, string, *string) ([]chain.Transaction, string, error)
			}{{"original", originalTwoPassTransactionPage}, {"candidate", boundedTransactionPage}} {
				b.Run(variant.name, func(b *testing.B) {
					b.ReportAllocs()
					b.ResetTimer()
					for i := 0; i < b.N; i++ {
						if err := store.View(func(snapshot Database) error { _, _, err := variant.run(snapshot, 25, "", tc.account); return err }); err != nil {
							b.Fatal(err)
						}
					}
				})
			}
		})
	}
}
