package consensus

import (
	"bytes"
	"context"
	"fmt"
	"reflect"
	"testing"
	"time"

	abci "github.com/cometbft/cometbft/abci/types"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

func TestClassicTransferLargeLotSelection(t *testing.T) {
	key := deterministicPrivateKey(41)
	sender := mustNativeAddress(t, key)
	receiver := mustNativeAddress(t, deterministicPrivateKey(42))
	network := chain.DefaultNetworkConfig("testnet")
	for _, tt := range []struct {
		name       string
		amount     int64
		feeAddress string
	}{
		{"exact-first-lot", 9, "ynx_validator_fee"},
		{"fee-uses-next-lot", 10, "ynx_validator_fee"},
		{"fee-returns-to-sender", 4, sender},
	} {
		t.Run(tt.name, func(t *testing.T) {
			lots := map[string]int64{"a-spent": 0, "b-first": 10}
			trace := map[string]chain.TrustTraceLot{
				"a-spent": {LastInbound: "earlier"},
				"b-first": {LastInbound: "earlier"},
				"c-000":   {LastInbound: "earlier"},
			}
			for i := range 62 {
				lots[fmt.Sprintf("c-%03d", i)] = 20
			}
			app := &Application{
				migration:    chain.ConsensusMigrationState{Network: network},
				feeRecipient: tt.feeAddress,
				committed: CommittedState{
					Height: 1, TraceLots: trace,
					Accounts: []chain.ConsensusAccount{{Address: sender, Balance: 1250, Lots: lots}},
				},
			}
			tx, err := NewSignedTransfer(key, network.ChainID, receiver, tt.amount, 1)
			if err != nil {
				t.Fatal(err)
			}
			raw, err := EncodeSignedTransaction(tx)
			if err != nil {
				t.Fatal(err)
			}
			ctx := context.Background()
			blockTime := time.Unix(100, 0)
			state := app.committedExecutionStateView()
			before := nativeProjection(t, state)
			check, err := app.CheckTx(ctx, &abci.RequestCheckTx{Tx: raw})
			if err != nil || check.Code != abci.CodeTypeOK {
				t.Fatalf("classic CheckTx result=%v err=%v", check, err)
			}
			proposal, err := app.PrepareProposal(ctx, &abci.RequestPrepareProposal{Height: 2, Time: blockTime, Txs: [][]byte{raw, raw}})
			if err != nil || len(proposal.Txs) != 1 || !bytes.Equal(proposal.Txs[0], raw) {
				t.Fatalf("proposal must retain just the first valid nonce: result=%v err=%v", proposal, err)
			}
			got, gotExecution, err := app.applyTransaction(state, raw, 2, blockTime)
			if err != nil {
				t.Fatal(err)
			}
			hash := SignedTransactionHash(raw)
			want, wantExecution, err := app.applyNativeTransfer(state, tx, hash, 2, blockTime, true)
			if err != nil {
				t.Fatal(err)
			}
			if !bytes.Equal(nativeProjection(t, got), nativeProjection(t, want)) ||
				!reflect.DeepEqual(got.traceLots, want.traceLots) ||
				!reflect.DeepEqual(got.nativeTransfers, want.nativeTransfers) ||
				!reflect.DeepEqual(gotExecution, wantExecution) {
				t.Fatal("classic execution differs from the fully ordered lot path")
			}
			for id, lot := range trace {
				if lot.LastInbound != "earlier" {
					t.Fatalf("attempt modified its input trace for lot %q", id)
				}
			}
			if !bytes.Equal(before, nativeProjection(t, state)) {
				t.Fatal("attempt modified its input accounts or fees")
			}
		})
	}
}
