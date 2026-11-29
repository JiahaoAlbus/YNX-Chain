package indexer

import (
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"strings"
	"testing"
	"time"
)

func TestAccountHelperRejectsUnroundtrippableCursor(t *testing.T) {
	for _, tc := range []struct{ name, account, hash string }{
		{"invalid-account", string([]byte{'A', 0xff}), "first"},
		{"invalid-hash", "Alice", string([]byte{'T', 0xff})},
	} {
		t.Run(tc.name, func(t *testing.T) {
			db := Database{Transactions: map[string]chain.Transaction{
				tc.hash: {Hash: tc.hash, From: tc.account, Timestamp: time.Unix(2, 0)},
				"older": {Hash: "older", From: tc.account, Timestamp: time.Unix(1, 0)},
			}}
			page, cursor, err := AccountTransactionsPage(db, tc.account, 1, "")
			if err == nil || cursor != "" || page != nil {
				t.Fatalf("issued unusable cursor: page=%d cursor=%q err=%v", len(page), cursor, err)
			}
		})
	}
}

func TestAccountHelperUTF8CursorStillPaginates(t *testing.T) {
	account := "账户-Alice"
	hash := "交易-1"
	db := Database{Transactions: map[string]chain.Transaction{
		hash:    {Hash: hash, From: account, Timestamp: time.Unix(2, 0)},
		"older": {Hash: "older", From: account, Timestamp: time.Unix(1, 0)},
	}}
	first, cursor, err := AccountTransactionsPage(db, account, 1, "")
	if err != nil || len(first) != 1 || first[0].Hash != hash || !strings.HasPrefix(cursor, exactAccountHelperCursorPrefix) {
		t.Fatalf("first=%v cursor=%q err=%v", first, cursor, err)
	}
	next, last, err := AccountTransactionsPage(db, account, 1, cursor)
	if err != nil || len(next) != 1 || next[0].Hash != "older" || last != "" {
		t.Fatalf("next=%v cursor=%q err=%v", next, last, err)
	}
}
