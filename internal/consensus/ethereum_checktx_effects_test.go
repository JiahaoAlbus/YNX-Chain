package consensus

import (
	"context"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	abci "github.com/cometbft/cometbft/abci/types"
)

func TestClassicEthereumCheckTxPreservesAdmissionAndLedgerEffects(t *testing.T) {
	key := deterministicPrivateKey(35)
	sender := mustNativeAddress(t, key)
	recipient := mustNativeAddress(t, deterministicPrivateKey(36))
	network := chain.DefaultNetworkConfig("testnet")
	legacyRaw, legacy, err := NewEthereumLegacyTransfer(key, network.ChainID, 0, 2, recipient, 3)
	if err != nil {
		t.Fatal(err)
	}
	accessRaw, access, err := NewEthereumAccessListTransfer(key, network.ChainID, 0, 2, recipient, 3)
	if err != nil {
		t.Fatal(err)
	}
	dynamicRaw, dynamic, err := NewEthereumDynamicFeeTransfer(key, network.ChainID, 0, 3, 5, recipient, 3)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	for _, tc := range []struct {
		name, envelope, hash string
		raw                  []byte
		balance, lots        int64
		feeAddress           string
		duplicate            bool
		wantCode             uint32
		wantLog              string
	}{
		{"legacy", EthereumLegacyTransferType, legacy.Hash, legacyRaw, 200_000, 200_000, "ynx_validator_fee", false, 0, ""},
		{"access-list-fee-returns-to-sender", EthereumAccessListTransferType, access.Hash, accessRaw, 200_000, 200_000, sender, false, 0, ""},
		{"dynamic-fee-recipient-alias", EthereumDynamicFeeTransferType, dynamic.Hash, dynamicRaw, 200_000, 200_000, recipient, false, 0, ""},
		{"duplicate-receipt", EthereumLegacyTransferType, legacy.Hash, legacyRaw, 200_000, 200_000, "ynx_validator_fee", true, CodeInvalidNonce, "Ethereum transaction hash was already committed"},
		{"fee-cap-before-receipt", EthereumDynamicFeeTransferType, dynamic.Hash, dynamicRaw, 80_000, 80_000, "ynx_validator_fee", true, CodeInsufficientYNXT, "insufficient YNXT balance for Ethereum value and maximum gas fee exposure"},
		{"fee-lot-fails-after-value", EthereumLegacyTransferType, legacy.Hash, legacyRaw, 200_000, 3, "ynx_validator_fee", false, CodeInsufficientYNXT, "insufficient traceable YNXT lot balance"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			receiptHash := "previous"
			if tc.duplicate {
				receiptHash = tc.hash
			}
			receipts := make([]BFTEVMReceipt, 2)
			receipts[0] = BFTEVMReceipt{TxHash: receiptHash, Logs: []BFTEVMLog{{Topics: []string{"preserve"}}}}
			receipts[1] = BFTEVMReceipt{TxHash: "spare capacity"}
			app := &Application{
				migration:    chain.ConsensusMigrationState{Network: network},
				feeRecipient: tc.feeAddress,
				committed: CommittedState{
					Version: CommittedStateVersion,
					Height:  3,
					Accounts: []chain.ConsensusAccount{
						{Address: sender, Balance: tc.balance, Lots: map[string]int64{"lot": tc.lots}},
					},
					EVMReceipts: receipts[:1],
					TraceLots:   map[string]chain.TrustTraceLot{"lot": {LotID: "lot", LastInbound: "previous"}},
				},
			}
			assertCheckTxMatchesIsolatedExecution(t, app, tc.raw)
			got, err := app.CheckTx(ctx, &abci.RequestCheckTx{Type: abci.CheckTxType_Recheck, Tx: tc.raw})
			if err != nil || got.Code != tc.wantCode || got.Log != tc.wantLog {
				t.Fatalf("recheck result=%v err=%v", got, err)
			}
			if receipts[0].Logs[0].Topics[0] != "preserve" || receipts[1].TxHash != "spare capacity" {
				t.Fatal("recheck changed committed receipt storage")
			}
			if tc.wantCode != abci.CodeTypeOK {
				return
			}
			if string(got.Data) != tc.hash || got.Info != tc.envelope ||
				got.GasUsed != int64(EthereumTransferGasLimit) || got.GasWanted != got.GasUsed {
				t.Fatalf("recheck lost the Ethereum response contract: %v", got)
			}
			state := app.committedExecutionStateView()
			next, _, err := app.applyTransaction(state, tc.raw, 4, time.Unix(10, 0))
			if err != nil {
				t.Fatal(err)
			}
			fee := next.feeEvents.events()
			index, ok := bftEVMReceiptIndex(next.evmReceipts, tc.hash)
			if !ok || next.evmReceipts[index].Status != "success" || next.traceLots["lot"].LastInbound != tc.hash ||
				len(fee) != 1 || fee[0].TxHash != tc.hash {
				t.Fatal("full execution lost its receipt, trace or fee")
			}
			if state.traceLots["lot"].LastInbound != "previous" || receipts[1].TxHash != "spare capacity" {
				t.Fatal("full execution changed committed storage")
			}
		})
	}
}
