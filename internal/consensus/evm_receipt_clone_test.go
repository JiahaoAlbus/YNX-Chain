package consensus

import (
	"bytes"
	"fmt"
	"reflect"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

func BenchmarkCloneBFTEVMReceiptHistory(b *testing.B) {
	for _, tc := range []struct {
		name   string
		size   int
		logged bool
	}{{"one-logged", 1, true}, {"many-logged", 4096, true}, {"many-plain", 4096, false}} {
		b.Run(tc.name, func(b *testing.B) {
			receipts := make([]BFTEVMReceipt, tc.size)
			for i := range receipts {
				receipts[i] = BFTEVMReceipt{TxHash: fmt.Sprintf("%064x", i+1), BlockHeight: int64(i + 1), Status: "success"}
				if tc.logged {
					receipts[i].StorageWrites = []chain.StorageWrite{{Slot: "slot", NewValue: "new"}}
					receipts[i].Logs = []BFTEVMLog{{Topics: []string{"transfer", "sender", "receiver"}, Data: "data"}}
				}
			}
			b.ReportAllocs()
			for b.Loop() {
				cloned := cloneBFTEVMReceipts(receipts)
				if len(cloned) != len(receipts) || cloned[len(cloned)-1].TxHash != receipts[len(receipts)-1].TxHash {
					b.Fatal("clone lost receipt history")
				}
			}
		})
	}
}

func TestBFTEVMReceiptClonePreservesHistoryAndIsolation(t *testing.T) {
	// A shared source backing array must still produce independent records.
	logs := []BFTEVMLog{{Topics: []string{"one", "two"}, Data: "data"}, {Topics: []string{}}}
	writes := []chain.StorageWrite{{Slot: "slot", NewValue: "original"}}
	input := []BFTEVMReceipt{
		{TxHash: "first", StorageWrites: writes, Logs: logs},
		{TxHash: "second", StorageWrites: writes, Logs: logs},
		{TxHash: "nil source"},
		{TxHash: "empty source", StorageWrites: []chain.StorageWrite{}, Logs: []BFTEVMLog{}},
	}
	originalClone := func(values []BFTEVMReceipt) []BFTEVMReceipt {
		out := make([]BFTEVMReceipt, len(values))
		copy(out, values)
		for i := range out {
			out[i].StorageWrites = append([]chain.StorageWrite(nil), out[i].StorageWrites...)
			out[i].Logs = cloneBFTEVMLogs(out[i].Logs)
		}
		return out
	}
	for _, values := range [][]BFTEVMReceipt{nil, {}, input[:1], input} {
		want, got := originalClone(values), cloneBFTEVMReceipts(values)
		if !reflect.DeepEqual(want, got) || !bytes.Equal(mustJSON(t, want), mustJSON(t, got)) {
			t.Fatal("receipt clone changed historical shape or serialized bytes")
		}
	}

	got := cloneBFTEVMReceipts(input)
	got[0].Logs[0].Topics[0] = "changed"
	got[0].Logs[0].Topics = append(got[0].Logs[0].Topics, "added")
	got[0].Logs[1].Data = "changed"
	got[0].Logs = append(got[0].Logs, BFTEVMLog{Data: "added"})
	got[0].StorageWrites[0].NewValue = "changed"
	got[0].StorageWrites = append(got[0].StorageWrites, chain.StorageWrite{NewValue: "added"})
	if !reflect.DeepEqual(got[1], originalClone(input)[1]) ||
		input[0].Logs[0].Topics[0] != "one" || input[0].Logs[1].Data != "" ||
		input[0].StorageWrites[0].NewValue != "original" {
		t.Fatal("cloned receipt writes crossed a receipt or source boundary")
	}
}
