package consensus

import (
	"bytes"
	"context"
	"encoding/json"
	"reflect"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	abci "github.com/cometbft/cometbft/abci/types"
)

func TestClassicProposalTraceOwnership(t *testing.T) {
	key := deterministicPrivateKey(33)
	sender := mustNativeAddress(t, key)
	receiver := mustNativeAddress(t, deterministicPrivateKey(34))
	network := chain.DefaultNetworkConfig("testnet")
	native := func(nonce uint64, amount int64) []byte {
		t.Helper()
		tx, err := NewSignedTransfer(key, network.ChainID, receiver, amount, nonce)
		if err != nil {
			t.Fatal(err)
		}
		raw, err := EncodeSignedTransaction(tx)
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
	ethereum := func(nonce uint64) []byte {
		t.Helper()
		raw, _, err := NewEthereumLegacyTransfer(key, network.ChainID, nonce, 2, receiver, 3)
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
	type step struct {
		payload []byte
		code    uint32
		log     string
	}
	first := native(1, 3)
	for _, tc := range []struct {
		name  string
		lots  int64
		steps []step
	}{
		{"classic-failures-and-resume", 10, []step{
			{first, 0, ""},
			{first, CodeInvalidNonce, "signed transaction nonce 1 must equal next account nonce 2"},
			{native(2, 200_001), CodeInsufficientYNXT, "insufficient YNXT balance for amount and fee"},
			{native(2, 6), CodeInsufficientYNXT, "insufficient traceable YNXT lot balance"},
			{native(2, 2), 0, ""},
			{native(3, 1), 0, ""},
		}},
		{"mixed-classic-and-ethereum", 200_000, []step{
			{first, 0, ""},
			{native(2, 3), 0, ""},
			{ethereum(4), CodeInvalidNonce, "Ethereum transaction nonce 4 must equal current account nonce 2"},
			{ethereum(2), 0, ""},
			{native(4, 3), 0, ""},
			{native(5, 3), 0, ""},
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			app := &Application{
				migration:    chain.ConsensusMigrationState{Network: network},
				feeRecipient: "ynx_validator_fee",
				committed: CommittedState{
					Version: CommittedStateVersion, Height: 5,
					Accounts: []chain.ConsensusAccount{
						{Address: sender, Balance: 200_000, Lots: map[string]int64{"lot": tc.lots}},
					},
					TraceLots: map[string]chain.TrustTraceLot{
						"lot":    {LotID: "lot", LastInbound: "previous"},
						"unused": {LotID: "unused", LastInbound: "unrelated"},
					},
				},
			}
			stateBytes := func(s executionState) []byte {
				data, err := json.Marshal(struct {
					Accounts []chain.ConsensusAccount
					Fees     []BFTFeeEvent
					Trace    map[string]chain.TrustTraceLot
					Native   []BFTNativeTransfer
					Ethereum []BFTEVMReceipt
				}{cloneExecutionAccounts(s), s.feeEvents.events(), s.traceLots, s.nativeTransfers, s.evmReceipts})
				if err != nil {
					t.Fatal(err)
				}
				return data
			}
			view := app.committedExecutionStateView()
			committed := stateBytes(view)
			reference, proposal := view, view
			at := time.Unix(100, 0)
			ctx := context.Background()
			var all, selected [][]byte
			var ownsTrace bool
			for i, item := range tc.steps {
				all = append(all, item.payload)
				previous := stateBytes(proposal)
				index := uint32(len(selected))
				want, wantResult, wantErr := app.applyTransactionAt(reference, item.payload, 6, at, index)
				got, gotResult, gotErr := app.executeTransactionAt(proposal, item.payload, 6, at, index, false, &ownsTrace)
				if !reflect.DeepEqual(wantResult, gotResult) || (wantErr == nil) != (gotErr == nil) {
					t.Fatalf("step %d execution result differs: reference err=%v, proposal err=%v", i, wantErr, gotErr)
				}
				if item.code != abci.CodeTypeOK {
					if gotErr == nil || transactionCode(gotErr) != item.code || gotErr.Error() != item.log ||
						transactionCode(wantErr) != item.code || wantErr.Error() != item.log {
						t.Fatalf("step %d failure differs: reference err=%v, proposal err=%v", i, wantErr, gotErr)
					}
					if !bytes.Equal(previous, stateBytes(proposal)) {
						t.Fatalf("step %d failed attempt changed the previous proposal state", i)
					}
				} else {
					if gotErr != nil || !bytes.Equal(stateBytes(got), stateBytes(want)) {
						t.Fatalf("step %d balances, fee, trace, or receipts differ: err=%v", i, gotErr)
					}
					reference, proposal = want, got
					selected = append(selected, item.payload)
				}
				if !bytes.Equal(committed, stateBytes(view)) {
					t.Fatalf("step %d changed the committed view", i)
				}
				prepared, err := app.PrepareProposal(ctx, &abci.RequestPrepareProposal{Height: 6, Time: at, Txs: all})
				if err != nil || !reflect.DeepEqual(prepared.Txs, selected) {
					t.Fatalf("step %d prepared unexpected sequence: result=%v err=%v", i, prepared, err)
				}
				accepted, err := app.ProcessProposal(ctx, &abci.RequestProcessProposal{Height: 6, Time: at, Txs: selected})
				if err != nil || accepted.Status != abci.ResponseProcessProposal_ACCEPT {
					t.Fatalf("step %d valid proposal rejected: result=%v err=%v", i, accepted, err)
				}
				if item.code != abci.CodeTypeOK {
					invalid := append(append([][]byte(nil), selected...), item.payload)
					rejected, err := app.ProcessProposal(ctx, &abci.RequestProcessProposal{Height: 6, Time: at, Txs: invalid})
					if err != nil || rejected.Status != abci.ResponseProcessProposal_REJECT {
						t.Fatalf("step %d invalid proposal accepted: result=%v err=%v", i, rejected, err)
					}
				}
				if !bytes.Equal(committed, stateBytes(app.committedExecutionStateView())) {
					t.Fatalf("step %d proposal entry points mutated committed storage", i)
				}
			}
		})
	}
}
