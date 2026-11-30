package consensus

import (
	"bytes"
	"context"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	abci "github.com/cometbft/cometbft/abci/types"
)

func TestClassicFinalizeTraceOwnership(t *testing.T) {
	key := deterministicPrivateKey(33)
	sender := mustNativeAddress(t, key)
	receiver := mustNativeAddress(t, deterministicPrivateKey(34))
	network := chain.DefaultNetworkConfig("testnet")
	devnet := chain.NewDevnet(network)
	const lotCount = 64
	const senderBalance = 500_000
	for i := range lotCount {
		amount := int64(senderBalance / lotCount)
		if i == 0 {
			amount += senderBalance % lotCount
		}
		if _, _, err := devnet.FaucetWithRequest(sender, amount, fmt.Sprintf("public-local-finalize-regression-lot-%04d", i)); err != nil {
			t.Fatal(err)
		}
	}
	devnet.ProduceBlock()
	migration, err := devnet.ExportConsensusMigrationState()
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "state.json")
	app, err := NewPersistentApplication(migration, path)
	if err != nil {
		t.Fatal(err)
	}
	height := int64(migration.Height) + 1
	if _, err := app.InitChain(ctx, &abci.RequestInitChain{ChainId: "ynx_6423-1", InitialHeight: height}); err != nil {
		t.Fatal(err)
	}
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
	ethereum, _, err := NewEthereumLegacyTransfer(key, network.ChainID, 2, 2, receiver, 3)
	if err != nil {
		t.Fatal(err)
	}
	accessList, _, err := NewEthereumAccessListTransfer(key, network.ChainID, 3, 2, receiver, 3)
	if err != nil {
		t.Fatal(err)
	}
	capTooHigh, _, err := NewEthereumDynamicFeeTransfer(key, network.ChainID, 4, 3, 99, receiver, 3)
	if err != nil {
		t.Fatal(err)
	}
	dynamic, _, err := NewEthereumDynamicFeeTransfer(key, network.ChainID, 4, 3, 5, receiver, 3)
	if err != nil {
		t.Fatal(err)
	}
	first := native(1, 3)
	request := &abci.RequestFinalizeBlock{
		Height: height, Time: time.Unix(100, 0),
		Txs: [][]byte{first, native(2, 3), first, native(3, 500_001), ethereum, ethereum, accessList, capTooHigh, dynamic, native(6, 3), native(7, 3)},
	}
	codes := []uint32{0, 0, CodeInvalidNonce, CodeInsufficientYNXT, 0, CodeInvalidNonce, 0, CodeInsufficientYNXT, 0, 0, 0}

	state, err := app.prepareConsensusExecution(app.committedExecutionStateView(), height)
	if err != nil {
		t.Fatal(err)
	}
	wantResults := make([]*abci.ExecTxResult, len(request.Txs))
	for i, raw := range request.Txs {
		next, execution, err := app.applyTransactionAt(state, raw, height, request.Time, uint32(i))
		if err != nil {
			wantResults[i] = &abci.ExecTxResult{Code: transactionCode(err), Log: err.Error(), Data: execution.resultData}
		} else {
			state = next
			wantResults[i] = &abci.ExecTxResult{
				Data: executionResultData(execution, raw), GasUsed: execution.gasUsed(),
				Log: execution.typeName, Events: []abci.Event{execution.event},
			}
		}
		if wantResults[i].Code != codes[i] {
			t.Fatalf("fixture transaction %d: got code %d (%s), want %d", i, wantResults[i].Code, wantResults[i].Log, codes[i])
		}
	}
	reference, err := sealCommittedStateOwned(app.validatedMigration, height, state)
	if err != nil {
		t.Fatal(err)
	}
	encode := func(s CommittedState) []byte {
		t.Helper()
		result, err := encodeCommittedStateJSON(s)
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	committedBefore := encode(app.committed)
	wantState := encode(reference)
	var selected [][]byte
	for i, code := range codes {
		if code == abci.CodeTypeOK {
			selected = append(selected, request.Txs[i])
		}
	}
	prepared, err := app.PrepareProposal(ctx, &abci.RequestPrepareProposal{Height: height, Time: request.Time, Txs: request.Txs})
	if err != nil || !reflect.DeepEqual(prepared.Txs, selected) {
		t.Fatalf("prepared proposal differs from isolated execution: response=%v err=%v", prepared, err)
	}
	accepted, err := app.ProcessProposal(ctx, &abci.RequestProcessProposal{Height: height, Time: request.Time, Txs: selected})
	if err != nil || accepted.Status != abci.ResponseProcessProposal_ACCEPT {
		t.Fatalf("valid proposal rejected: response=%v err=%v", accepted, err)
	}
	rejected, err := app.ProcessProposal(ctx, &abci.RequestProcessProposal{Height: height, Time: request.Time, Txs: request.Txs})
	if err != nil || rejected.Status != abci.ResponseProcessProposal_REJECT {
		t.Fatalf("invalid proposal accepted: response=%v err=%v", rejected, err)
	}
	if !bytes.Equal(committedBefore, encode(app.committed)) {
		t.Fatal("proposal processing mutated previously committed state")
	}
	finalized, err := app.FinalizeBlock(ctx, request)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(finalized.TxResults, wantResults) || hex.EncodeToString(finalized.AppHash) != reference.AppHash {
		t.Fatal("FinalizeBlock changed the transaction results or AppHash")
	}
	if app.pending == nil || !bytes.Equal(wantState, encode(*app.pending)) {
		t.Fatal("pending fee, account, receipt or trace differs from isolated execution")
	}
	if !bytes.Equal(committedBefore, encode(app.committed)) {
		t.Fatal("finalization mutated previously committed state")
	}
	blocker := filepath.Join(t.TempDir(), "ordinary-file")
	if err := os.WriteFile(blocker, []byte("prevents directory creation"), 0o600); err != nil {
		t.Fatal(err)
	}
	app.statePath = filepath.Join(blocker, "state.json")
	if _, err := app.Commit(ctx, &abci.RequestCommit{}); err == nil {
		t.Fatal("commit should fail before writing through a regular file")
	}
	if !bytes.Equal(committedBefore, encode(app.committed)) || app.pending == nil ||
		!bytes.Equal(wantState, encode(*app.pending)) {
		t.Fatal("failed persistence mutated committed or retryable pending state")
	}
	app.statePath = path
	if _, err := app.Commit(ctx, &abci.RequestCommit{}); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(wantState, encode(app.committed)) {
		t.Fatal("committed state differs from isolated execution")
	}
	recovered, err := NewPersistentApplication(migration, path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(wantState, encode(recovered.committed)) {
		t.Fatal("recovered state differs from isolated execution")
	}
}
