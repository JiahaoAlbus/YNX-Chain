package indexer

import (
	"fmt"
	"reflect"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

// Compare the overlay against the old copy-and-overwrite validation input,
// including conflicting entries and error precedence. Neither source map may
// be changed by validation.
func TestBatchOverlayMatchesHistoricalMapCopy(t *testing.T) {
	value := func(height uint64, hash string) chain.Transaction {
		return chain.Transaction{Hash: "same", BlockNum: height, BlockHash: hash}
	}
	entries := []struct {
		name string
		has  bool
		tx   chain.Transaction
	}{
		{"missing", false, chain.Transaction{}},
		{"same-block", true, value(2, "two")},
		{"old-block", true, value(1, "one")},
		{"empty-block-hash", true, value(2, "")},
		{"zero-value", true, chain.Transaction{}},
	}
	blocks := []chain.Block{
		overlayBlock(2, "two", "one", "same"),
		overlayBlock(2, "two", "one", "same", "same"),
		overlayBlock(2, "two", "one", "same", ""),
		overlayBlock(2, "two", "one", "other", "same"),
	}
	badHeight := overlayBlock(2, "two", "one", "same")
	badHeight.Transactions[0].BlockNum = 9
	blocks = append(blocks, badHeight)
	badHash := overlayBlock(2, "two", "one", "same")
	badHash.Transactions[0].BlockHash = "other"
	blocks = append(blocks, badHash)
	for _, history := range entries {
		for _, batch := range entries {
			for i, block := range blocks {
				t.Run(fmt.Sprintf("%s/%s/%d", history.name, batch.name, i), func(t *testing.T) {
					base, overlay, merged := map[string]chain.Transaction{}, map[string]chain.Transaction{}, map[string]chain.Transaction{}
					if history.has {
						base["same"] = history.tx
						merged["same"] = history.tx
					}
					if batch.has {
						overlay["same"] = batch.tx
						merged["same"] = batch.tx
					}
					baseBefore := make(map[string]chain.Transaction, len(base))
					for k, v := range base {
						baseBefore[k] = v
					}
					overlayBefore := make(map[string]chain.Transaction, len(overlay))
					for k, v := range overlay {
						overlayBefore[k] = v
					}
					want := validateBlockTransactions(block, merged)
					got := validateBlockTransactions(block, overlay, base)
					if (want == nil) != (got == nil) || want != nil && got.Error() != want.Error() {
						t.Fatalf("legacy=%v overlay=%v", want, got)
					}
					if !reflect.DeepEqual(base, baseBefore) || !reflect.DeepEqual(overlay, overlayBefore) {
						t.Fatal("validator mutated an input map")
					}
				})
			}
		}
	}
}
