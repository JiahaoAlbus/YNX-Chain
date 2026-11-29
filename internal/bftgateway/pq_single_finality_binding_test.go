package bftgateway

import (
	"bytes"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	cmtjson "github.com/cometbft/cometbft/libs/json"
	coretypes "github.com/cometbft/cometbft/rpc/core/types"
)

// Change only the first local synthetic RPC response's result code or log;
// neither transaction bytes nor any signature-verification callback changes.
func TestPQSingleRejectedFinalityFirstIndexBinding(t *testing.T) {
	f := newPQFinalityRejectedFixture(t)
	if f.tx.TxResult.Code == 0 || f.tx.TxResult.Code == ^uint32(0) {
		t.Fatal("fixture failure code cannot be varied")
	}
	g := finalityGateway(t, f)
	outer := consensus.SignedTransactionHash(f.f.payload)
	native := consensus.SignedTransactionHash(f.f.wire)
	route := "/txs/" + outer + "/pq-finality-proof"
	initial := f.status.SyncInfo
	for _, tc := range []struct {
		name              string
		first             int
		pending, newer    bool
		status            int
		result, errorText string
		reads             int
	}{
		{"same-code", 0, false, false, http.StatusOK, "collected", "", 2},
		{"different-first-log", 3, false, false, http.StatusOK, "collected", "", 2},
		{"different-first-code", 1, false, false, http.StatusBadGateway, "unavailable", "finality single execution result differs from first indexed original", 2},
		{"different-first-code-pending", 1, true, false, http.StatusBadGateway, "unavailable", "finality single execution result differs from first indexed original", 2},
		{"same-code-pending", 0, true, false, http.StatusAccepted, "pending", "", 2},
		{"newer-reported-height", 0, false, true, http.StatusOK, "collected", "", 2},
		{"first-success-without-data", 2, false, false, http.StatusBadGateway, "unavailable", "successful single PQ result lacks exact ABCI identity data", 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f.status.SyncInfo = initial
			if tc.pending {
				f.status.SyncInfo.LatestBlockHeight = f.tx.Height
				f.status.SyncInfo.LatestBlockHash = bytes.Clone(f.blocks[0].Header.Hash())
			}
			if tc.newer {
				f.status.SyncInfo.LatestBlockHeight = f.tx.Height + 2
				f.status.SyncInfo.LatestBlockHash = bytes.Repeat([]byte{0xa5}, 32)
			}
			var reads atomic.Int32
			f.mutate = func(path string, raw []byte) []byte {
				if path != "/tx" {
					return raw
				}
				if reads.Add(1) != 1 || tc.first == 0 {
					return raw
				}
				var v coretypes.ResultTx
				if err := cmtjson.Unmarshal(raw, &v); err != nil {
					t.Errorf("decode original synthetic result: %v", err)
					return raw
				}
				if tc.first == 1 {
					v.TxResult.Code++
				} else if tc.first == 2 {
					v.TxResult.Code = 0
				} else {
					v.TxResult.Log = "different synthetic log"
				}
				out, err := cmtjson.Marshal(&v)
				if err != nil {
					t.Errorf("encode synthetic result: %v", err)
					return raw
				}
				return out
			}
			defer func() { f.mutate = nil }()
			code, view := finalityRouteGET(t, g, route)
			if code != tc.status || view.Status != tc.result || view.IndependentFinality || view.ProofVerification != "not-performed" || view.ABCITransactionHash != outer {
				t.Fatalf("status=%d result=%s error=%q", code, view.Status, view.Error)
			}
			if tc.errorText != "" && view.Error != tc.errorText {
				t.Fatalf("error=%q want %q", view.Error, tc.errorText)
			}
			if tc.errorText != "" && view.Proof != nil {
				t.Fatal("conflicting source became proof")
			}
			if tc.status == http.StatusOK && (view.Proof == nil || view.ObservedExecutionStatus != "rejected" || view.NativeTransactionHash != native) {
				t.Fatal("consistent original missing proof")
			}
			if tc.pending && tc.errorText == "" && (view.Proof != nil || view.ObservedExecutionStatus != "rejected") {
				t.Fatal("pending original altered")
			}
			if int(reads.Load()) != tc.reads {
				t.Fatalf("read count=%d want %d (%s)", reads.Load(), tc.reads, strings.Join(f.requests, ","))
			}
		})
	}
}
