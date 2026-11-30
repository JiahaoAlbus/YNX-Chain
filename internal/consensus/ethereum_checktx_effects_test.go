package consensus

import (
	"context"
	"crypto/sha256"
	"fmt"
	"math"
	"sort"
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
		nonce                uint64
		senderMissing        bool
		recipientBalance     int64
	}{
		{"legacy", EthereumLegacyTransferType, legacy.Hash, legacyRaw, 200_000, 200_000, "ynx_validator_fee", false, 0, "", 0, false, 100},
		{"access-list-fee-returns-to-sender", EthereumAccessListTransferType, access.Hash, accessRaw, 200_000, 200_000, sender, false, 0, "", 0, false, 100},
		{"dynamic-fee-recipient-alias", EthereumDynamicFeeTransferType, dynamic.Hash, dynamicRaw, 200_000, 200_000, recipient, false, 0, "", 0, false, 100},
		{"missing-recipient-and-fee", EthereumLegacyTransferType, legacy.Hash, legacyRaw, 200_000, 200_000, "ynx_validator_fee", false, 0, "", 0, false, 0},
		{"missing-sender", EthereumLegacyTransferType, legacy.Hash, legacyRaw, 0, 0, "ynx_validator_fee", false, CodeInsufficientYNXT, "Ethereum transaction sender account does not exist", 0, true, 100},
		{"duplicate-receipt", EthereumLegacyTransferType, legacy.Hash, legacyRaw, 200_000, 200_000, "ynx_validator_fee", true, CodeInvalidNonce, "Ethereum transaction hash was already committed", 0, false, 0},
		{"nonce-before-balance-and-receipt", EthereumLegacyTransferType, legacy.Hash, legacyRaw, 1, 1, "ynx_validator_fee", true, CodeInvalidNonce, "Ethereum transaction nonce 0 must equal current account nonce 1", 1, false, 100},
		{"fee-cap-before-receipt", EthereumDynamicFeeTransferType, dynamic.Hash, dynamicRaw, 80_000, 80_000, "ynx_validator_fee", true, CodeInsufficientYNXT, "insufficient YNXT balance for Ethereum value and maximum gas fee exposure", 0, false, 0},
		{"recipient-overflow-before-lot-failure", EthereumLegacyTransferType, legacy.Hash, legacyRaw, 200_000, 1, "ynx_validator_fee", false, CodeInvalidTx, "native recipient balance would overflow", 0, false, math.MaxInt64},
		{"fee-lot-fails-after-value", EthereumLegacyTransferType, legacy.Hash, legacyRaw, 200_000, 3, "ynx_validator_fee", false, CodeInsufficientYNXT, "insufficient traceable YNXT lot balance", 0, false, 100},
	} {
		t.Run(tc.name, func(t *testing.T) {
			receiptHash := "previous"
			if tc.duplicate {
				receiptHash = tc.hash
			}
			receipts := make([]BFTEVMReceipt, 2)
			receipts[0] = BFTEVMReceipt{TxHash: receiptHash, Logs: []BFTEVMLog{{Topics: []string{"preserve"}}}}
			receipts[1] = BFTEVMReceipt{TxHash: "spare capacity"}
			accounts := make([]chain.ConsensusAccount, 0, 131)
			for i := 1; i <= 128; i++ {
				accounts = append(accounts, chain.ConsensusAccount{Address: fmt.Sprintf("0x%040x", i), Balance: 7, Lots: map[string]int64{"unrelated": 7}})
			}
			if !tc.senderMissing {
				accounts = append(accounts, chain.ConsensusAccount{Address: sender, Balance: tc.balance, Nonce: tc.nonce, Lots: map[string]int64{"lot": tc.lots}})
			}
			if tc.recipientBalance > 0 {
				accounts = append(accounts, chain.ConsensusAccount{Address: recipient, Balance: tc.recipientBalance, Lots: map[string]int64{"lot": tc.recipientBalance}})
				if tc.feeAddress != sender && tc.feeAddress != recipient {
					accounts = append(accounts, chain.ConsensusAccount{Address: tc.feeAddress, Balance: 50, Lots: map[string]int64{"lot": 50}})
				}
			}
			sort.Slice(accounts, func(i, j int) bool { return accounts[i].Address < accounts[j].Address })
			app := &Application{
				migration:    chain.ConsensusMigrationState{Network: network},
				feeRecipient: tc.feeAddress,
				committed: CommittedState{
					Version:     CommittedStateVersion,
					Height:      3,
					Accounts:    accounts,
					EVMReceipts: receipts[:1],
					TraceLots:   map[string]chain.TrustTraceLot{"lot": {LotID: "lot", LastInbound: "previous"}},
				},
			}
			assertCheckTxMatchesIsolatedExecution(t, app, tc.raw)
			got, err := app.CheckTx(ctx, &abci.RequestCheckTx{Type: abci.CheckTxType_Recheck, Tx: tc.raw})
			if err != nil || got.Code != tc.wantCode || got.Log != tc.wantLog {
				t.Fatalf("recheck result=%v err=%v", got, err)
			}
			wire, err := got.Marshal()
			if err != nil {
				t.Fatal(err)
			}
			t.Logf("ABCI response sha256=%x", sha256.Sum256(wire))
			if receipts[0].Logs[0].Topics[0] != "preserve" || receipts[1].TxHash != "spare capacity" {
				t.Fatal("recheck changed committed receipt storage")
			}
			if tc.wantCode != abci.CodeTypeOK {
				state := app.committedExecutionStateView()
				_, _, err := app.applyTransaction(state, tc.raw, 4, time.Unix(10, 0))
				if err == nil || transactionCode(err) != tc.wantCode || err.Error() != tc.wantLog {
					t.Fatalf("full execution rejection differs: %v", err)
				}
				if receipts[0].TxHash != receiptHash || receipts[0].Logs[0].Topics[0] != "preserve" ||
					receipts[1].TxHash != "spare capacity" || state.traceLots["lot"].LastInbound != "previous" {
					t.Fatal("rejected full execution changed history or trace")
				}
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
	t.Run("sender-and-recipient-must-differ", func(t *testing.T) {
		app := &Application{feeRecipient: sender}
		_, _, err := app.executeAuthorizedEthereumValueTransfer(executionState{}, authorizedEthereumValueTransfer{
			EnvelopeType: EthereumLegacyTransferType, From: sender, To: sender, Hash: legacy.Hash,
			GasLimit: EthereumTransferGasLimit, Value: 3, Fee: 42_000, MaximumGasFee: 42_000,
		}, 4, time.Time{}, true, false)
		if err == nil || transactionCode(err) != CodeInvalidTx || err.Error() != "invalid authorized Ethereum business values" {
			t.Fatalf("unexpected result for identical sender, recipient, and fee account: %v", err)
		}
	})
}
