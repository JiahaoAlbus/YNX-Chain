package consensus

import (
	"encoding/json"
	"fmt"
	"math/rand"
	"reflect"
	"sort"
	"testing"
	"time"
)

// originalNativeReceiptInsert retains the exact pre-candidate operation,
// including its use of the shared insertion primitive and detached copy.
func originalNativeReceiptInsert(records []BFTNativeTransfer, receipt BFTNativeTransfer) []BFTNativeTransfer {
	owned := append([]BFTNativeTransfer(nil), records...)
	return insertPayRecord(owned, receipt, func(v BFTNativeTransfer) string { return v.TransactionHash })
}

func syntheticReceipt(key string, marker int) BFTNativeTransfer {
	return BFTNativeTransfer{TransactionHash: key, From: fmt.Sprintf("from-%d", marker), To: "to", Amount: int64(marker), Fee: 1, BlockHeight: int64(marker + 1), CommittedAt: time.Unix(int64(marker), 7).UTC()}
}

func TestNativeReceiptInsertionDifferentialAndIsolation(t *testing.T) {
	rng := rand.New(rand.NewSource(1130))
	for iteration := 0; iteration < 1200; iteration++ {
		n := iteration % 49
		capacity := n
		if iteration%3 == 0 {
			capacity += 8
		}
		var records []BFTNativeTransfer
		if iteration != 0 {
			records = make([]BFTNativeTransfer, n, capacity)
		}
		for i := range records {
			records[i] = syntheticReceipt(fmt.Sprintf("%02d", rng.Intn(22)), iteration*100+i)
		}
		// The original binary search is also compared on unordered inputs;
		// do not silently grant it a different ordering contract.
		if iteration%5 != 0 {
			sort.SliceStable(records, func(i, j int) bool { return records[i].TransactionHash < records[j].TransactionHash })
		}
		all := records[:cap(records)]
		for i := n; i < len(all); i++ {
			all[i] = syntheticReceipt("unused", i)
		}
		before := append([]BFTNativeTransfer(nil), all...)
		receipt := syntheticReceipt(fmt.Sprintf("%02d", rng.Intn(22)), iteration)
		want := originalNativeReceiptInsert(records, receipt)
		got := insertNativeTransferReceipt(records, receipt)
		if !reflect.DeepEqual(got, want) || !reflect.DeepEqual(all, before) && len(all) != 0 {
			t.Fatalf("case=%d len=%d cap=%d got=%+v want=%+v", iteration, n, capacity, got, want)
		}
		gotJSON, err := json.Marshal(got)
		if err != nil {
			t.Fatal(err)
		}
		wantJSON, err := json.Marshal(want)
		if err != nil || string(gotJSON) != string(wantJSON) {
			t.Fatalf("case=%d canonical JSON differs: %v", iteration, err)
		}
		if iteration%250 == 0 {
			for _, version := range []int{7, 13, 14, CommittedStateVersion} {
				actual := CommittedState{Version: version, NativeTransfers: got}
				expected := CommittedState{Version: version, NativeTransfers: want}
				a, errA := actual.calculateHash()
				b, errB := expected.calculateHash()
				if errA != nil || errB != nil || a != b {
					t.Fatalf("case=%d version=%d hash differs: %q/%v vs %q/%v", iteration, version, a, errA, b, errB)
				}
			}
		}
		got[0].TransactionHash = "mutated-result"
		if !reflect.DeepEqual(all, before) && len(all) != 0 {
			t.Fatalf("case=%d output mutated input backing array", iteration)
		}
		if len(records) > 0 {
			resultBefore := append([]BFTNativeTransfer(nil), got...)
			records[len(records)/2].From = "mutated-input"
			if !reflect.DeepEqual(got, resultBefore) {
				t.Fatalf("case=%d input mutated result", iteration)
			}
		}
	}
}

func TestNativeReceiptInsertionPriorVersionsRemainDetached(t *testing.T) {
	var records []BFTNativeTransfer
	var versions [][]BFTNativeTransfer
	var snapshots [][]BFTNativeTransfer
	for i := 0; i < 96; i++ {
		versions = append(versions, records)
		snapshots = append(snapshots, append([]BFTNativeTransfer(nil), records...))
		records = insertNativeTransferReceipt(records, syntheticReceipt(fmt.Sprintf("%02d", (i*17)%31), i))
		for j := range versions {
			if !reflect.DeepEqual(versions[j], snapshots[j]) {
				t.Fatalf("iteration %d changed prior version %d", i, j)
			}
		}
	}
}

var nativeReceiptBenchmarkResult []BFTNativeTransfer

func BenchmarkNativeReceiptInsertion(b *testing.B) {
	for _, n := range []int{0, 1, 2, 3, 4, 7, 16, 128, 1024} {
		for _, scenario := range []struct{ name, key string }{{"front", "-"}, {"middle_duplicate", fmt.Sprintf("%08d", n/2)}, {"back", "z"}} {
			for _, implementation := range []struct {
				name   string
				insert func([]BFTNativeTransfer, BFTNativeTransfer) []BFTNativeTransfer
			}{{"original", originalNativeReceiptInsert}, {"candidate", insertNativeTransferReceipt}} {
				b.Run(fmt.Sprintf("n=%d/%s/%s", n, scenario.name, implementation.name), func(b *testing.B) {
					records := make([]BFTNativeTransfer, n, n+8)
					for i := range records {
						records[i] = syntheticReceipt(fmt.Sprintf("%08d", i), i)
					}
					receipt := syntheticReceipt(scenario.key, 9999)
					b.ReportAllocs()
					b.ResetTimer()
					for i := 0; i < b.N; i++ {
						nativeReceiptBenchmarkResult = implementation.insert(records, receipt)
					}
				})
			}
		}
	}
}
