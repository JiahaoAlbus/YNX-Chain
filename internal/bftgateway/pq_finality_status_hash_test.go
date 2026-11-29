package bftgateway

import (
	"bytes"
	"net/http"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
)

// Only the synthetic status response is changed. The actual collector issues
// read-only requests to the local synthetic RPC fixture.
func TestPQFinalityStatusSameHeightHashes(t *testing.T) {
	f := newPQFinalityFixture(t, consensus.PQTransferType)
	g := finalityGateway(t, f)
	hash := consensus.SignedTransactionHash(f.f.wire)
	initial := f.status.SyncInfo
	wrong := bytes.Repeat([]byte{0xa5}, 32)
	cases := []struct {
		name     string
		update   func()
		code     int
		expected string
		message  string
	}{
		{"matching", func() {}, http.StatusOK, "collected", ""},
		{"earliest-h-wrong", func() { f.status.SyncInfo.EarliestBlockHash = bytes.Clone(wrong) }, http.StatusBadGateway, "unavailable", "finality RPC earliest block differs from actual execution block"},
		{"latest-successor-wrong", func() { f.status.SyncInfo.LatestBlockHash = bytes.Clone(wrong) }, http.StatusBadGateway, "unavailable", "finality RPC latest block differs from actual successor block"},
		{"pending-matching", func() {
			f.status.SyncInfo.LatestBlockHeight = f.tx.Height
			f.status.SyncInfo.LatestBlockHash = bytes.Clone(f.blocks[0].Header.Hash())
		}, http.StatusAccepted, "pending", ""},
		{"pending-earliest-wrong", func() {
			f.status.SyncInfo.LatestBlockHeight = f.tx.Height
			f.status.SyncInfo.LatestBlockHash = bytes.Clone(f.blocks[0].Header.Hash())
			f.status.SyncInfo.EarliestBlockHash = bytes.Clone(wrong)
		}, http.StatusBadGateway, "unavailable", "finality RPC earliest block differs from actual execution block"},
		{"pending-both-wrong", func() {
			f.status.SyncInfo.LatestBlockHeight = f.tx.Height
			f.status.SyncInfo.LatestBlockHash = bytes.Clone(wrong)
			f.status.SyncInfo.EarliestBlockHash = bytes.Clone(wrong)
		}, http.StatusBadGateway, "unavailable", "pending successor status differs from actual execution block"},
		{"different-heights-not-compared", func() {
			f.status.SyncInfo.EarliestBlockHeight = f.tx.Height - 1
			f.status.SyncInfo.EarliestBlockHash = bytes.Clone(wrong)
			f.status.SyncInfo.LatestBlockHeight = f.tx.Height + 2
			f.status.SyncInfo.LatestBlockHash = bytes.Clone(wrong)
		}, http.StatusOK, "collected", ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f.status.SyncInfo = initial
			tc.update()
			code, view := finalityGET(t, g, hash)
			if code != tc.code || view.Status != tc.expected || view.IndependentFinality || view.ProofVerification != "not-performed" {
				t.Fatalf("got status %d view=%+v, want %d %s", code, view, tc.code, tc.expected)
			}
			if view.Error != tc.message {
				t.Fatalf("error = %q, want %q", view.Error, tc.message)
			}
			if tc.code != http.StatusOK && view.Proof != nil {
				t.Fatal("unavailable/pending unexpectedly contains proof")
			}
		})
	}
}
