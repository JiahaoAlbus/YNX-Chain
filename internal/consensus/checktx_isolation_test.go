package consensus

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	abcitypes "github.com/cometbft/cometbft/abci/types"
	"github.com/decred/dcrd/dcrec/secp256k1/v4"
)

func assertCheckTxMatchesIsolatedExecution(t *testing.T, app *Application, payload []byte) {
	t.Helper()
	before, err := json.Marshal(app.committed)
	if err != nil {
		t.Fatal(err)
	}
	_, execution, executionErr := app.applyTransaction(app.cloneExecutionState(), payload, 0, time.Time{})
	want := &abcitypes.ResponseCheckTx{}
	if executionErr != nil {
		want.Code, want.Log = transactionCode(executionErr), executionErr.Error()
	} else {
		want.Data, want.Info = []byte(execution.resultHash(payload)), execution.typeName
		want.GasWanted, want.GasUsed = execution.gasUsed(), execution.gasUsed()
	}
	for i := 0; i < 2; i++ {
		got, err := app.CheckTx(context.Background(), &abcitypes.RequestCheckTx{Tx: payload})
		if err != nil || !reflect.DeepEqual(got, want) {
			t.Fatalf("CheckTx changed isolated execution result: got=%+v want=%+v err=%v", got, want, err)
		}
		after, err := json.Marshal(app.committed)
		if err != nil || !bytes.Equal(before, after) {
			t.Fatal("CheckTx mutated committed records", err)
		}
	}
}

func TestCheckTxPreservesCommittedStateAndSpareCapacity(t *testing.T) {
	key := deterministicPrivateKey(91)
	sender := mustNativeAddress(t, key)
	recipient := mustNativeAddress(t, deterministicPrivateKey(92))
	for _, lots := range []int64{2, 3, 100} {
		for _, feeTarget := range []string{"ynx_validator_fee", sender, recipient} {
			accounts := make([]chain.ConsensusAccount, 8)
			accounts[0] = chain.ConsensusAccount{Address: sender, Balance: 100, Lots: map[string]int64{"lot": lots}}
			accounts[1] = chain.ConsensusAccount{Address: "capacity guard", Balance: 17, Lots: map[string]int64{"guard": 17}}
			fees := make([]BFTFeeEvent, 8)
			fees[0], fees[1] = BFTFeeEvent{ID: "existing"}, BFTFeeEvent{ID: "capacity guard"}
			app := &Application{migration: chain.ConsensusMigrationState{Network: chain.DefaultNetworkConfig("testnet")}, feeRecipient: feeTarget, committed: CommittedState{Accounts: accounts[:1], FeeEvents: fees[:1]}}
			beforeAccounts, _ := json.Marshal(accounts)
			beforeFees, _ := json.Marshal(fees)
			tx, err := NewSignedTransfer(key, 6423, recipient, 3, 1)
			if err != nil {
				t.Fatal(err)
			}
			payload, err := EncodeSignedTransaction(tx)
			if err != nil {
				t.Fatal(err)
			}
			assertCheckTxMatchesIsolatedExecution(t, app, payload)
			assertCheckTxMatchesIsolatedExecution(t, app, []byte(`{"type":"invalid"}`))
			var wg sync.WaitGroup
			for i := 0; i < 8; i++ {
				wg.Add(1)
				go func() {
					defer wg.Done()
					_, _ = app.CheckTx(context.Background(), &abcitypes.RequestCheckTx{Tx: payload})
				}()
			}
			wg.Wait()
			afterAccounts, _ := json.Marshal(accounts)
			afterFees, _ := json.Marshal(fees)
			if !bytes.Equal(afterAccounts, beforeAccounts) || !bytes.Equal(afterFees, beforeFees) {
				t.Fatalf("CheckTx changed shared account/history backing: lots=%d fee=%s", lots, feeTarget)
			}
		}
	}
}

func TestClassicCheckTxPreservesAdmissionAndLedgerEffects(t *testing.T) {
	key := deterministicPrivateKey(93)
	sender := mustNativeAddress(t, key)
	receiver := mustNativeAddress(t, deterministicPrivateKey(94))
	network := chain.DefaultNetworkConfig("testnet")
	tx, err := NewSignedTransfer(key, network.ChainID, receiver, 3, 1)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := EncodeSignedTransaction(tx)
	if err != nil {
		t.Fatal(err)
	}
	hash := SignedTransactionHash(raw)
	ctx := context.Background()
	for _, tc := range []struct {
		name             string
		lotBalance       int64
		senderBalance    int64
		nonce            uint64
		recipientBalance int64
		wantCode         uint32
		wantLog          string
	}{
		{"valid-transfer", 100, 100, 0, 0, abcitypes.CodeTypeOK, ""},
		{"fee-fails-after-amount", 3, 100, 0, 0, CodeInsufficientYNXT, "insufficient traceable YNXT lot balance"},
		{"nonce-before-insufficient-balance", 1, 1, 2, 0, CodeInvalidNonce, "signed transaction nonce 1 must equal next account nonce 3"},
		{"recipient-overflow-before-lot-failure", 1, 100, 0, math.MaxInt64, CodeInvalidTx, "native recipient balance would overflow"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			accounts := []chain.ConsensusAccount{{Address: sender, Balance: tc.senderBalance, Nonce: tc.nonce, Lots: map[string]int64{"lot": tc.lotBalance}}}
			if tc.recipientBalance != 0 {
				i, _ := accountIndex(accounts, receiver)
				accounts = append(accounts, chain.ConsensusAccount{})
				copy(accounts[i+1:], accounts[i:])
				accounts[i] = chain.ConsensusAccount{Address: receiver, Balance: tc.recipientBalance}
			}
			app := &Application{
				migration:    chain.ConsensusMigrationState{Network: network},
				feeRecipient: "ynx_validator_fee",
				committed: CommittedState{
					Version:         CommittedStateVersion,
					Height:          2,
					Accounts:        accounts,
					TraceLots:       map[string]chain.TrustTraceLot{"lot": {LotID: "lot", LastInbound: "previous"}},
					NativeTransfers: []BFTNativeTransfer{{TransactionHash: "previous"}},
				},
			}
			assertCheckTxMatchesIsolatedExecution(t, app, raw)
			check, err := app.CheckTx(ctx, &abcitypes.RequestCheckTx{Tx: raw, Type: abcitypes.CheckTxType_Recheck})
			if err != nil || check.Code != tc.wantCode || check.Log != tc.wantLog {
				t.Fatalf("recheck result=%v err=%v", check, err)
			}
			proposal, err := app.ProcessProposal(ctx, &abcitypes.RequestProcessProposal{Height: 3, Txs: [][]byte{raw}})
			if err != nil {
				t.Fatal(err)
			}
			state := app.committedExecutionStateView()
			next, _, err := app.applyTransaction(state, raw, 3, time.Unix(100, 0))
			if tc.wantCode != abcitypes.CodeTypeOK {
				if err == nil || transactionCode(err) != tc.wantCode || proposal.Status != abcitypes.ResponseProcessProposal_REJECT {
					t.Fatalf("invalid transfer must reject application and proposal: result=%v err=%v", proposal, err)
				}
				if app.committed.TraceLots["lot"].LastInbound != "previous" || len(app.committed.NativeTransfers) != 1 {
					t.Fatal("failed attempt published trace or receipts")
				}
				return
			}
			if err != nil || proposal.Status != abcitypes.ResponseProcessProposal_ACCEPT {
				t.Fatalf("valid transfer must execute and pass proposal: result=%v err=%v", proposal, err)
			}
			if next.traceLots["lot"].LastInbound != hash || len(next.nativeTransfers) != 2 ||
				next.nativeTransfers[0].TransactionHash != hash || next.nativeTransfers[1].TransactionHash != "previous" ||
				len(next.feeEvents.events()) != 1 {
				t.Fatal("full execution lost the transfer's trace, receipt, or fee")
			}
			if app.committed.TraceLots["lot"].LastInbound != "previous" || len(app.committed.NativeTransfers) != 1 {
				t.Fatal("execution modified shared committed state")
			}
		})
	}
	t.Run("ethereum-keeps-gas-and-hash", func(t *testing.T) {
		raw, tx, err := NewEthereumLegacyTransfer(key, network.ChainID, 0, 2, receiver, 3)
		if err != nil {
			t.Fatal(err)
		}
		app := &Application{
			migration:    chain.ConsensusMigrationState{Network: network},
			feeRecipient: "ynx_validator_fee",
			committed: CommittedState{
				Version: CommittedStateVersion,
				Height:  2,
				Accounts: []chain.ConsensusAccount{
					{Address: sender, Balance: 100_000, Lots: map[string]int64{"lot": 100_000}},
				},
			},
		}
		assertCheckTxMatchesIsolatedExecution(t, app, raw)
		check, err := app.CheckTx(ctx, &abcitypes.RequestCheckTx{Tx: raw})
		if err != nil || check.Code != abcitypes.CodeTypeOK || string(check.Data) != tx.Hash ||
			check.Info != EthereumLegacyTransferType || check.GasWanted != int64(EthereumTransferGasLimit) || check.GasUsed != int64(EthereumTransferGasLimit) {
			t.Fatalf("Ethereum CheckTx result=%v err=%v", check, err)
		}
	})
}

func BenchmarkCheckTxTransfer(b *testing.B) {
	root := os.Getenv("YNX_CHAIN_CHECKTX_DIR")
	if root == "" {
		b.Skip("set YNX_CHAIN_CHECKTX_DIR to existing isolated performance fixture directory")
	}
	payload, err := os.ReadFile(filepath.Join(root, "local-performance-migration.json"))
	if err != nil {
		b.Fatal(err)
	}
	var migration chain.ConsensusMigrationState
	if err := json.Unmarshal(payload, &migration); err != nil {
		b.Fatal(err)
	}
	app, err := NewApplication(migration)
	if err != nil {
		b.Fatal(err)
	}
	app.committed, err = loadCommittedState(filepath.Join(root, "abci-run-1234288681/state.json"), migration)
	if err != nil || len(app.committed.FeeEvents) != 1024 {
		b.Fatal("real 1024-transfer fixture required", err)
	}
	senderSeed := sha256.Sum256([]byte("YNX_LOCAL_PERFORMANCE_TEST_ONLY_0"))
	recipientSeed := sha256.Sum256([]byte("YNX_LOCAL_PERFORMANCE_TEST_ONLY_64"))
	key := secp256k1.PrivKeyFromBytes(senderSeed[:])
	recipient, err := NativeAddress(secp256k1.PrivKeyFromBytes(recipientSeed[:]).PubKey().SerializeCompressed())
	if err != nil {
		b.Fatal(err)
	}
	sender, err := NativeAddress(key.PubKey().SerializeCompressed())
	if err != nil {
		b.Fatal(err)
	}
	index, ok := accountIndex(app.committed.Accounts, sender)
	if !ok {
		b.Fatal("fixture sender missing")
	}
	tx, err := NewSignedTransfer(key, migration.Network.ChainID, recipient, 1, app.committed.Accounts[index].Nonce+1)
	if err != nil {
		b.Fatal(err)
	}
	raw, err := EncodeSignedTransaction(tx)
	if err != nil {
		b.Fatal(err)
	}
	before, err := json.Marshal(app.committed)
	if err != nil {
		b.Fatal(err)
	}
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		response, err := app.CheckTx(context.Background(), &abcitypes.RequestCheckTx{Tx: raw})
		if err != nil || response.Code != 0 {
			b.Fatal("CheckTx rejected valid signed transfer", response, err)
		}
	}
	b.StopTimer()
	after, err := json.Marshal(app.committed)
	if err != nil || !bytes.Equal(before, after) {
		b.Fatal("benchmark mutated committed state", err)
	}
}
