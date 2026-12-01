package indexer

import (
	"fmt"
	"sort"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

// boundedTransactionPage is used only with the indexer's fixed, pure all-feed
// and exact-account predicates. The generic filteredTransactionsPage remains
// unchanged for arbitrary callers and for noncanonical in-memory databases.
func boundedTransactionPage(db Database, limit int, after string, account *string) ([]chain.Transaction, string, error) {
	limit = normalizePageLimit(limit)
	anchor, anchorExists := db.Transactions[after]
	scan := transactionPageScan{account: account, after: after, anchor: anchor, anchorExists: anchorExists, found: after == "", candidates: make([]chain.Transaction, 0, limit+1)}
	for key, tx := range db.Transactions {
		if !scan.visit(key, tx, limit+1) {
			break
		}
	}
	return scan.result(db, limit)
}

// Only the fixed all-feed and exact-account predicates reach this scan. The
// public/generic callback path retains its original single-call behavior.
type transactionPageScan struct {
	account      *string
	after        string
	anchor       chain.Transaction
	anchorExists bool
	found        bool
	invalid      bool
	candidates   []chain.Transaction
}

func (s *transactionPageScan) includes(tx chain.Transaction) bool {
	return s.account == nil || tx.From == *s.account || tx.To == *s.account || tx.Sponsor == *s.account
}

// A mismatched included key or monotonic timestamp requires the legacy sort.
// A false return discards any partial heap through result's fallback.
func (s *transactionPageScan) visit(key string, tx chain.Transaction, capacity int) bool {
	if !s.includes(tx) {
		return true
	}
	if key != tx.Hash || tx.Timestamp != tx.Timestamp.Round(0) {
		s.invalid = true
		return false
	}
	if s.after != "" {
		if tx.Hash == s.after {
			s.found = true
			return true
		}
		if !s.anchorExists || !transactionPageBefore(s.anchor, tx) {
			return true
		}
	}
	s.candidates = transactionPageHeapAdd(s.candidates, tx, capacity)
	return true
}

func (s *transactionPageScan) result(db Database, limit int) ([]chain.Transaction, string, error) {
	if s.invalid {
		return filteredTransactionsPage(db, limit, s.after, s.includes)
	}
	if !s.found {
		return nil, "", fmt.Errorf("transaction cursor position is no longer retained")
	}
	if len(s.candidates) == 0 {
		return nil, "", nil
	}
	sort.Slice(s.candidates, func(i, j int) bool { return transactionPageBefore(s.candidates[i], s.candidates[j]) })
	next := ""
	page := s.candidates
	if len(page) > limit {
		next = page[limit-1].Hash
		clear(page[limit:])
		page = page[:limit]
	}
	// The candidate rows already belong to this request. Copy their nested
	// fields under View and keep unused capacity outside the returned page.
	chain.DetachTransactionDetails(page)
	return page[:len(page):len(page)], next, nil
}

// transactionPageBefore is the original v1 comparison, with no timestamp
// conversion or tie-break changes.
func transactionPageBefore(a, b chain.Transaction) bool {
	if a.Timestamp.Equal(b.Timestamp) {
		return a.Hash < b.Hash
	}
	return a.Timestamp.After(b.Timestamp)
}

// The worst retained row is the root; additions need O(log(limit)) comparisons
// and at most limit+1 transaction values, independent of history length.
func transactionPageHeapAdd(items []chain.Transaction, tx chain.Transaction, capacity int) []chain.Transaction {
	if len(items) < capacity {
		items = append(items, tx)
		for i := len(items) - 1; i > 0; {
			parent := (i - 1) / 2
			if !transactionPageBefore(items[parent], items[i]) {
				break
			}
			items[parent], items[i] = items[i], items[parent]
			i = parent
		}
		return items
	}
	if !transactionPageBefore(tx, items[0]) {
		return items
	}
	items[0] = tx
	for parent := 0; ; {
		left := 2*parent + 1
		if left >= len(items) {
			break
		}
		worst := left
		if right := left + 1; right < len(items) && transactionPageBefore(items[left], items[right]) {
			worst = right
		}
		if !transactionPageBefore(items[parent], items[worst]) {
			break
		}
		items[parent], items[worst] = items[worst], items[parent]
		parent = worst
	}
	return items
}
