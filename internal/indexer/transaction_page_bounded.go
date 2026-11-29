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
	include := func(tx chain.Transaction) bool {
		return account == nil || tx.From == *account || tx.To == *account || tx.Sponsor == *account
	}
	// Only included rows participate in the original sort and cursor lookup.
	// A mismatched included key can hide duplicate hashes; an included
	// monotonic time can make mixed-time ordering differ from wall-only
	// ordering. Keep the original algorithm for either case, which Store.Save
	// accepts. The all-feed predicate includes every row.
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
	// Preserve the legacy nil empty page and detach nested fields under View.
	page := append([]chain.Transaction(nil), candidates...)
	for i := range page {
		page[i] = cloneTransactionForRead(page[i])
	}
	return page, next, nil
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
