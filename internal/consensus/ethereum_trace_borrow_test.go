package consensus

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	abci "github.com/cometbft/cometbft/abci/types"
)

// The reference uses the original full clone and the original executor.
func originalClassicEthereumApply(a *Application, state executionState, raw []byte, height int64, at time.Time) (executionState, transactionExecution, error) {
	kind, err := TransactionEnvelopeType(raw)
	if err != nil {
		return executionState{}, transactionExecution{}, invalidTransaction(CodeInvalidTx, err)
	}
	if err = validateHistoricalRuntimeEnvelope(state, kind); err != nil {
		return executionState{}, transactionExecution{}, invalidTransaction(CodeInvalidTx, err)
	}
	return a.applyEthereumValueTransfer(a.cloneTransactionState(state), raw, height, at)
}

func TestClassicEthereumTraceBorrowDifferential(t *testing.T) {
	key := deterministicPrivateKey(1)
	sender := mustNativeAddress(t, key)
	recipient := mustNativeAddress(t, deterministicPrivateKey(255))
	devnet := chain.NewDevnet(chain.DefaultNetworkConfig("testnet"))
	if _, err := devnet.Faucet(sender, 200000); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 16; i++ {
		if _, err := devnet.Faucet(mustNativeAddress(t, deterministicPrivateKey(byte(i+2))), 1); err != nil {
			t.Fatal(err)
		}
	}
	devnet.ProduceBlock()
	migration, err := devnet.ExportConsensusMigrationState()
	if err != nil {
		t.Fatal(err)
	}
	app, err := NewApplication(migration)
	if err != nil {
		t.Fatal(err)
	}
	height := int64(migration.Height) + 1
	at := time.Unix(1802736000, 0).UTC()
	for _, tc := range []struct {
		name    string
		chainID int64
		nonce   uint64
		to      string
		value   int64
		trace   string
		feeSelf bool
	}{
		{"valid", migration.Network.ChainID, 0, recipient, 125, "normal", false},
		{"receipt-history-isolation", migration.Network.ChainID, 0, recipient, 125, "normal", false},
		{"access-list", migration.Network.ChainID, 0, recipient, 125, "normal", false},
		{"dynamic-fee", migration.Network.ChainID, 0, recipient, 125, "normal", false},
		{"valid-nil-trace", migration.Network.ChainID, 0, recipient, 125, "nil", false},
		{"valid-empty-trace", migration.Network.ChainID, 0, recipient, 125, "empty", false},
		{"self-transfer", migration.Network.ChainID, 0, sender, 125, "normal", false},
		{"fee-sender", migration.Network.ChainID, 0, recipient, 125, "normal", true},
		{"nonce", migration.Network.ChainID, 1, recipient, 125, "normal", false},
		{"balance", migration.Network.ChainID, 0, recipient, 999999, "normal", false},
		{"late-lot-failure", migration.Network.ChainID, 0, recipient, 125, "normal", false},
		{"wrong-chain", 1, 0, recipient, 125, "normal", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fee := app.feeRecipient
			if tc.feeSelf {
				app.feeRecipient = sender
			}
			defer func() { app.feeRecipient = fee }()
			var raw []byte
			var err error
			switch tc.name {
			case "access-list":
				raw, _, err = NewEthereumAccessListTransfer(key, tc.chainID, tc.nonce, 2, tc.to, tc.value)
			case "dynamic-fee":
				raw, _, err = NewEthereumDynamicFeeTransfer(key, tc.chainID, tc.nonce, 2, 5, tc.to, tc.value)
			default:
				raw, _, err = NewEthereumLegacyTransfer(key, tc.chainID, tc.nonce, 2, tc.to, tc.value)
			}
			if tc.name == "self-transfer" {
				if err == nil || err.Error() != "Ethereum transfer requires distinct canonical sender and recipient addresses" {
					t.Fatalf("original constructor did not reject self transfer: %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			state := app.committedExecutionStateView()
			if tc.name == "receipt-history-isolation" {
				// A spare slot must not let this transaction write into its
				// predecessor. Model the payloads of an older contract call.
				history := []BFTEVMReceipt{
					{TxHash: strings.Repeat("0", 64), Action: ActionIDEContractCall,
						StorageWrites: []chain.StorageWrite{{NewValue: "original"}},
						Logs:          []BFTEVMLog{{Data: "original", Topics: []string{"original"}}}},
					{TxHash: strings.Repeat("f", 64), Logs: []BFTEVMLog{}},
					{TxHash: "unused-slot"},
				}
				state.evmReceipts = history[:2]
			}
			if tc.name == "late-lot-failure" {
				state.accounts = cloneExecutionAccounts(state)
				i, ok := accountIndex(state.accounts, sender)
				if !ok {
					t.Fatal("fixture sender missing")
				}
				state.accounts[i].Lots = map[string]int64{"synthetic-insufficient": 1}
			}
			switch tc.trace {
			case "nil":
				state.traceLots = nil
			case "empty":
				state.traceLots = map[string]chain.TrustTraceLot{}
			}
			beforeTrace := cloneTraceLots(state.traceLots)
			beforeAccounts := cloneExecutionAccounts(state)
			old, oldTx, oldErr := originalClassicEthereumApply(app, state, raw, height, at)
			next, newTx, newErr := app.applyTransactionAt(state, raw, height, at, 0)
			text := func(err error) string {
				if err == nil {
					return ""
				}
				return fmt.Sprintf("%d:%v", transactionCode(err), err)
			}
			if text(oldErr) != text(newErr) || !reflect.DeepEqual(oldTx, newTx) || !reflect.DeepEqual(old, next) {
				t.Fatalf("old error=%v new=%v; transaction or state differs", oldErr, newErr)
			}
			wantSuccess := tc.name == "valid" || tc.name == "receipt-history-isolation" || tc.name == "access-list" || tc.name == "dynamic-fee" || tc.name == "valid-nil-trace" || tc.name == "valid-empty-trace" || tc.name == "fee-sender"
			if (newErr == nil) != wantSuccess {
				t.Fatalf("unexpected success/failure: %v", newErr)
			}
			if tc.name == "late-lot-failure" && (transactionCode(newErr) != CodeInsufficientYNXT || newErr.Error() != "insufficient traceable YNXT lot balance") {
				t.Fatalf("unexpected late failure: %v", newErr)
			}
			if !reflect.DeepEqual(state.traceLots, beforeTrace) || !reflect.DeepEqual(cloneExecutionAccounts(state), beforeAccounts) {
				t.Fatal("source mutated")
			}
			if tc.name == "receipt-history-isolation" {
				got := next.evmReceipts
				if len(got) != 3 || got[0].TxHash != state.evmReceipts[0].TxHash ||
					got[1].TxHash != newTx.hash || got[2].TxHash != state.evmReceipts[1].TxHash {
					t.Fatal("successful transfer changed the order of the prior receipts")
				}
				got[0].Logs[0].Topics[0] = "changed-topic"
				got[0].Logs[0].Data = "changed-data"
				got[0].StorageWrites[0].NewValue = "changed-write"
				got[2].TxHash = "changed-hash"
				if !reflect.DeepEqual(state.evmReceipts[0], old.evmReceipts[0]) ||
					!reflect.DeepEqual(state.evmReceipts[1], old.evmReceipts[2]) {
					t.Fatal("changing a returned receipt mutated prior or sibling state")
				}
				if state.evmReceipts[:3][2].TxHash != "unused-slot" {
					t.Fatal("receipt insertion mutated the predecessor's spare capacity")
				}
				return
			}
			if newErr == nil {
				oldTrace := cloneTraceLots(old.traceLots)
				for id, lot := range next.traceLots {
					lot.LastInbound = "detached-candidate"
					next.traceLots[id] = lot
					break
				}
				if !reflect.DeepEqual(state.traceLots, beforeTrace) || !reflect.DeepEqual(old.traceLots, oldTrace) {
					t.Fatal("returned map aliases source or original result")
				}
				if tc.trace == "normal" {
					a, errA := sealCommittedStateOwned(app.validatedMigration, height, old)
					// Restore the candidate value from the original result for the
					// hash comparison after the deliberate alias check.
					next.traceLots = cloneTraceLots(old.traceLots)
					b, errB := sealCommittedStateOwned(app.validatedMigration, height, next)
					if errA != nil || errB != nil || a.AppHash != b.AppHash {
						t.Fatalf("seal hash differs %v %v", errA, errB)
					}
				}
			}
		})
	}
}

func TestClassicEthereumTraceBorrowThreeLayouts(t *testing.T) {
	for _, layout := range []string{"atomic-json", "snapshot-journal", "block-journal"} {
		t.Run(layout, func(t *testing.T) {
			key := deterministicPrivateKey(31)
			sender := mustNativeAddress(t, key)
			recipient := mustNativeAddress(t, deterministicPrivateKey(32))
			devnet := chain.NewDevnet(chain.DefaultNetworkConfig("testnet"))
			if _, err := devnet.Faucet(sender, 200000); err != nil {
				t.Fatal(err)
			}
			devnet.ProduceBlock()
			migration, err := devnet.ExportConsensusMigrationState()
			if err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(t.TempDir(), "state")
			open := func() (*Application, error) {
				switch layout {
				case "snapshot-journal":
					return NewJournaledApplication(migration, path)
				case "block-journal":
					return NewBlockJournaledApplication(migration, path)
				default:
					return NewPersistentApplication(migration, path)
				}
			}
			app, err := open()
			if err != nil {
				t.Fatal(err)
			}
			raw, tx, err := NewEthereumLegacyTransfer(key, migration.Network.ChainID, 0, 2, recipient, 125)
			if err != nil {
				t.Fatal(err)
			}
			before, err := encodeCommittedStateJSON(app.committed)
			if err != nil {
				t.Fatal(err)
			}
			check, err := app.CheckTx(context.Background(), &abci.RequestCheckTx{Tx: raw})
			if err != nil || check.Code != 0 {
				t.Fatalf("check=%+v %v", check, err)
			}
			after, err := encodeCommittedStateJSON(app.committed)
			if err != nil || !bytes.Equal(before, after) {
				t.Fatal("CheckTx mutated committed", err)
			}
			h := int64(migration.Height) + 1
			at := time.Unix(1802736000, 0).UTC()
			prepared, err := app.PrepareProposal(context.Background(), &abci.RequestPrepareProposal{Height: h, Time: at, MaxTxBytes: 1 << 20, Txs: [][]byte{raw, raw}})
			if err != nil || len(prepared.Txs) != 1 {
				t.Fatalf("prepare=%+v %v", prepared, err)
			}
			processed, err := app.ProcessProposal(context.Background(), &abci.RequestProcessProposal{Height: h, Time: at, Txs: prepared.Txs})
			if err != nil || processed.Status != abci.ResponseProcessProposal_ACCEPT {
				t.Fatalf("process=%+v %v", processed, err)
			}
			finalized, err := app.FinalizeBlock(context.Background(), &abci.RequestFinalizeBlock{Height: h, Time: at, Txs: [][]byte{raw, raw}})
			if err != nil || len(finalized.TxResults) != 2 || finalized.TxResults[0].Code != 0 || finalized.TxResults[1].Code != CodeInvalidNonce {
				t.Fatalf("finalize=%+v %v", finalized, err)
			}
			after, err = encodeCommittedStateJSON(app.committed)
			if err != nil || !bytes.Equal(before, after) {
				t.Fatal("Finalize mutated committed", err)
			}
			if _, err = app.Commit(context.Background(), &abci.RequestCommit{}); err != nil {
				t.Fatal(err)
			}
			cold, err := open()
			if err != nil {
				t.Fatal(err)
			}
			if cold.committed.AppHash != app.committed.AppHash || len(cold.committed.EVMReceipts) != 1 {
				t.Fatal("cold receipt or apphash mismatch")
			}
			updated := 0
			for _, lot := range cold.committed.TraceLots {
				if lot.LastInbound == tx.Hash {
					updated++
				}
			}
			if updated == 0 {
				t.Fatal("trace provenance missing")
			}
		})
	}
}

// Exercise the borrowed trace through a subsequent native transfer and a
// later block. The reference keeps the original first full clone.
func TestClassicEthereumTraceBorrowMixedSuccessor(t *testing.T) {
	key := deterministicPrivateKey(31)
	sender := mustNativeAddress(t, key)
	recipient := mustNativeAddress(t, deterministicPrivateKey(32))
	devnet := chain.NewDevnet(chain.DefaultNetworkConfig("testnet"))
	if _, err := devnet.Faucet(sender, 200000); err != nil {
		t.Fatal(err)
	}
	devnet.ProduceBlock()
	migration, err := devnet.ExportConsensusMigrationState()
	if err != nil {
		t.Fatal(err)
	}
	app, err := NewApplication(migration)
	if err != nil {
		t.Fatal(err)
	}
	h := int64(migration.Height) + 1
	at := time.Unix(1802736000, 0).UTC()
	eth, _, err := NewEthereumLegacyTransfer(key, migration.Network.ChainID, 0, 2, recipient, 125)
	if err != nil {
		t.Fatal(err)
	}
	native, err := NewSignedTransfer(key, migration.Network.ChainID, recipient, 1, 2)
	if err != nil {
		t.Fatal(err)
	}
	wire, err := EncodeSignedTransaction(native)
	if err != nil {
		t.Fatal(err)
	}
	initial := app.committedExecutionStateView()
	before := cloneTraceLots(initial.traceLots)
	old, oldResult, oldErr := originalClassicEthereumApply(app, initial, eth, h, at)
	next, newResult, newErr := app.applyTransactionAt(initial, eth, h, at, 0)
	if oldErr != nil || newErr != nil || !reflect.DeepEqual(oldResult, newResult) || !reflect.DeepEqual(old, next) {
		t.Fatalf("first execution differs: %v / %v", oldErr, newErr)
	}
	oldFirstTrace, nextFirstTrace := old.traceLots, next.traceLots
	oldPrior := cloneTraceLots(oldFirstTrace)
	nextPrior := cloneTraceLots(nextFirstTrace)
	old, oldResult, oldErr = app.applyTransactionAt(old, wire, h, at, 1)
	next, newResult, newErr = app.applyTransactionAt(next, wire, h, at, 1)
	if oldErr != nil || newErr != nil || !reflect.DeepEqual(oldResult, newResult) || !reflect.DeepEqual(old, next) {
		t.Fatalf("successor execution differs: %v / %v", oldErr, newErr)
	}
	if !reflect.DeepEqual(initial.traceLots, before) || !reflect.DeepEqual(oldPrior, nextPrior) || !reflect.DeepEqual(oldFirstTrace, oldPrior) || !reflect.DeepEqual(nextFirstTrace, nextPrior) {
		t.Fatal("prior trace changed")
	}
	oldSealed, err := sealCommittedStateOwned(app.validatedMigration, h, old)
	if err != nil {
		t.Fatal(err)
	}
	newSealed, err := sealCommittedStateOwned(app.validatedMigration, h, next)
	if err != nil || oldSealed.AppHash != newSealed.AppHash {
		t.Fatalf("sealed state differs: %v", err)
	}
	result, err := app.FinalizeBlock(context.Background(), &abci.RequestFinalizeBlock{Height: h, Time: at, Txs: [][]byte{eth, wire}})
	if err != nil || len(result.TxResults) != 2 || result.TxResults[0].Code != 0 || result.TxResults[1].Code != 0 || !bytes.Equal(result.AppHash, mustDecodeAppHash(t, oldSealed.AppHash)) {
		t.Fatalf("Finalize differs: %+v %v", result, err)
	}
	if _, err = app.Commit(context.Background(), &abci.RequestCommit{}); err != nil {
		t.Fatal(err)
	}
	oldNext, _, err := NewEthereumLegacyTransfer(key, migration.Network.ChainID, 2, 2, recipient, 1)
	if err != nil {
		t.Fatal(err)
	}
	result, err = app.FinalizeBlock(context.Background(), &abci.RequestFinalizeBlock{Height: h + 1, Time: at.Add(time.Second), Txs: [][]byte{oldNext, eth}})
	if err != nil || len(result.TxResults) != 2 || result.TxResults[0].Code != 0 || result.TxResults[1].Code != CodeInvalidNonce {
		t.Fatalf("later block=%+v %v", result, err)
	}
	if _, err = app.Commit(context.Background(), &abci.RequestCommit{}); err != nil {
		t.Fatal(err)
	}
}

func mustDecodeAppHash(t *testing.T, value string) []byte {
	t.Helper()
	b, err := hex.DecodeString(value)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestClassicEthereumTraceBorrowConcurrentChecks(t *testing.T) {
	key := deterministicPrivateKey(31)
	sender := mustNativeAddress(t, key)
	recipient := mustNativeAddress(t, deterministicPrivateKey(32))
	devnet := chain.NewDevnet(chain.DefaultNetworkConfig("testnet"))
	if _, err := devnet.Faucet(sender, 200000); err != nil {
		t.Fatal(err)
	}
	devnet.ProduceBlock()
	migration, err := devnet.ExportConsensusMigrationState()
	if err != nil {
		t.Fatal(err)
	}
	app, err := NewApplication(migration)
	if err != nil {
		t.Fatal(err)
	}
	raw, _, err := NewEthereumLegacyTransfer(key, migration.Network.ChainID, 0, 2, recipient, 125)
	if err != nil {
		t.Fatal(err)
	}
	before, err := encodeCommittedStateJSON(app.committed)
	if err != nil {
		t.Fatal(err)
	}
	const workers = 4
	start := make(chan struct{})
	ready := make(chan struct{}, workers)
	errors := make(chan error, workers)
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			ready <- struct{}{}
			<-start
			for j := 0; j < 4; j++ {
				check, err := app.CheckTx(context.Background(), &abci.RequestCheckTx{Tx: raw})
				if err != nil || check.Code != 0 {
					errors <- fmt.Errorf("check=%+v err=%v", check, err)
					return
				}
			}
		}()
	}
	for i := 0; i < workers; i++ {
		<-ready
	}
	close(start)
	h := int64(migration.Height) + 1
	result, err := app.FinalizeBlock(context.Background(), &abci.RequestFinalizeBlock{Height: h, Time: time.Unix(1802736000, 0).UTC(), Txs: [][]byte{raw}})
	wg.Wait()
	close(errors)
	for err := range errors {
		t.Error(err)
	}
	if err != nil || len(result.TxResults) != 1 || result.TxResults[0].Code != 0 {
		t.Fatalf("finalize=%+v %v", result, err)
	}
	after, err := encodeCommittedStateJSON(app.committed)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("committed changed before commit", err)
	}
	if _, err = app.Commit(context.Background(), &abci.RequestCommit{}); err != nil {
		t.Fatal(err)
	}
}

func TestOriginalAdapterTraceBorrowDifferential(t *testing.T) {
	var raw []byte
	for _, v := range originalEthereumVectors(t) {
		if v.Name == "padded_gas" {
			var err error
			raw, err = hex.DecodeString(strings.TrimPrefix(v.Raw, "0x"))
			if err != nil {
				t.Fatal(err)
			}
		}
	}
	if len(raw) == 0 {
		t.Fatal("original public vector missing")
	}
	original, err := DecodeEthereumValueTransfer(raw)
	if err != nil || !original.OriginalAdapter || original.Verify(6423) != nil {
		t.Fatal("original public adapter vector invalid", err)
	}
	devnet := chain.NewDevnet(chain.DefaultNetworkConfig("testnet"))
	if _, err = devnet.Faucet(original.From, 100); err != nil {
		t.Fatal(err)
	}
	devnet.ProduceBlock()
	if err = devnet.EnableAccountPQ(2); err != nil {
		t.Fatal(err)
	}
	migration, err := devnet.ExportConsensusMigrationState()
	if err != nil {
		t.Fatal(err)
	}
	app, err := NewApplication(migration)
	if err != nil {
		t.Fatal(err)
	}
	h := int64(migration.Height) + 1
	at := time.Unix(1802736000, 0).UTC()
	for _, name := range []string{"success", "missing-policy", "insufficient-balance"} {
		t.Run(name, func(t *testing.T) {
			state := app.committedExecutionStateView()
			if name == "missing-policy" {
				state.accountPolicy = nil
			}
			if name == "insufficient-balance" {
				state.accounts = cloneExecutionAccounts(state)
				i, ok := accountIndex(state.accounts, original.From)
				if !ok {
					t.Fatal("sender absent")
				}
				state.accounts[i].Balance = 0
			}
			before := cloneTraceLots(state.traceLots)
			old, oldTx, oldErr := originalClassicEthereumApply(app, state, raw, h, at)
			next, newTx, newErr := app.applyTransactionAt(state, raw, h, at, 0)
			text := func(err error) string {
				if err == nil {
					return ""
				}
				return fmt.Sprintf("%d:%v", transactionCode(err), err)
			}
			if text(oldErr) != text(newErr) || !reflect.DeepEqual(oldTx, newTx) || !reflect.DeepEqual(old, next) {
				t.Fatalf("original=%v candidate=%v", oldErr, newErr)
			}
			if (newErr == nil) != (name == "success") {
				t.Fatalf("unexpected result %v", newErr)
			}
			if !reflect.DeepEqual(state.traceLots, before) {
				t.Fatal("borrowed trace mutated")
			}
		})
	}
	result, err := app.FinalizeBlock(context.Background(), &abci.RequestFinalizeBlock{Height: h, Time: at, Txs: [][]byte{raw}})
	if err != nil || len(result.TxResults) != 1 || result.TxResults[0].Code != 0 {
		t.Fatalf("original adapter finalize=%+v %v", result, err)
	}
	if _, err = app.Commit(context.Background(), &abci.RequestCommit{}); err != nil {
		t.Fatal(err)
	}
}

func TestClassicEthereumTraceBorrowJournalUnknown(t *testing.T) {
	for _, layout := range []string{"snapshot-journal", "block-journal"} {
		t.Run(layout, func(t *testing.T) {
			key := deterministicPrivateKey(31)
			sender := mustNativeAddress(t, key)
			recipient := mustNativeAddress(t, deterministicPrivateKey(32))
			devnet := chain.NewDevnet(chain.DefaultNetworkConfig("testnet"))
			if _, err := devnet.Faucet(sender, 200000); err != nil {
				t.Fatal(err)
			}
			devnet.ProduceBlock()
			migration, err := devnet.ExportConsensusMigrationState()
			if err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(t.TempDir(), "state")
			open := func() (*Application, error) {
				if layout == "snapshot-journal" {
					return NewJournaledApplication(migration, path)
				}
				return NewBlockJournaledApplication(migration, path)
			}
			app, err := open()
			if err != nil {
				t.Fatal(err)
			}
			raw, _, err := NewEthereumLegacyTransfer(key, migration.Network.ChainID, 0, 2, recipient, 125)
			if err != nil {
				t.Fatal(err)
			}
			before, err := encodeCommittedStateJSON(app.committed)
			if err != nil {
				t.Fatal(err)
			}
			result, err := app.FinalizeBlock(context.Background(), &abci.RequestFinalizeBlock{Height: int64(migration.Height) + 1, Time: time.Unix(1802736000, 0).UTC(), Txs: [][]byte{raw}})
			if err != nil || len(result.TxResults) != 1 || result.TxResults[0].Code != 0 {
				t.Fatalf("Finalize=%+v %v", result, err)
			}
			pending, err := encodeCommittedStateJSON(*app.pending)
			if err != nil {
				t.Fatal(err)
			}
			sentinel := errors.New("synthetic append synced unknown")
			fired := false
			fault := func(stage string) error {
				if stage == "append_synced" {
					fired = true
					return sentinel
				}
				return nil
			}
			if app.journal != nil {
				app.journal.fault = fault
			}
			if app.blockJournal != nil {
				app.blockJournal.io.fault = fault
			}
			_, err = app.Commit(context.Background(), &abci.RequestCommit{})
			if !fired || !errors.Is(err, sentinel) || app.pending == nil {
				t.Fatalf("original error or pending missing: %v", err)
			}
			after, err := encodeCommittedStateJSON(app.committed)
			if err != nil || !bytes.Equal(before, after) {
				t.Fatal("UNKNOWN mutated committed", err)
			}
			cold, err := open()
			if err != nil {
				t.Fatal(err)
			}
			restored, err := encodeCommittedStateJSON(cold.committed)
			if err != nil || !bytes.Equal(pending, restored) {
				t.Fatal("complete journal did not reconcile", err)
			}
		})
	}
}
