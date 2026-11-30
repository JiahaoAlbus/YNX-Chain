package consensus

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	abcitypes "github.com/cometbft/cometbft/abci/types"
	"github.com/decred/dcrd/dcrec/secp256k1/v4"
)

func TestApplicationPersistsBoundedIDEDeployCallReceiptAndLogs(t *testing.T) {
	ctx := context.Background()
	key := deterministicPrivateKey(101)
	signer := mustNativeAddress(t, key)
	devnet := chain.NewDevnet(chain.DefaultNetworkConfig("testnet"))
	if _, err := devnet.Faucet(signer, 100); err != nil {
		t.Fatal(err)
	}
	devnet.ProduceBlock()
	migration, err := devnet.ExportConsensusMigrationState()
	if err != nil {
		t.Fatal(err)
	}
	statePath := filepath.Join(t.TempDir(), "ide-state.json")
	app, err := NewPersistentApplication(migration, statePath)
	if err != nil {
		t.Fatal(err)
	}

	source, bytecode := boundedContractFixture(t, "SampleEVMWriteCounter")
	deploy := IDEContractDeployPayload{Name: "SampleEVMWriteCounter", Source: source, DeployedBytecode: bytecode, ConstructorArgs: []string{"7"}, IdempotencyKey: "deploy-counter-1"}
	deploy.RequestHash = IDEDeployRequestHash(deploy.Name, deploy.Source, deploy.DeployedBytecode, deploy.ConstructorArgs, deploy.IdempotencyKey)
	deployRaw := mustIDEAction(t, key, ActionIDEContractDeploy, deploy, 1)
	deployHash := ApplicationActionHash(deployRaw)
	height := int64(migration.Height) + 1
	commitIDEBlock(t, app, height, time.Date(2026, 7, 12, 16, 0, 0, 0, time.UTC), deployRaw)

	var deploymentReceipt BFTEVMReceipt
	queryJSON(t, app, "/evm/receipts/"+deployHash, &deploymentReceipt)
	if !IsNativeAddress(deploymentReceipt.ContractAddress) || deploymentReceipt.To != "" || deploymentReceipt.Action != ActionIDEContractDeploy {
		t.Fatalf("bad deployment receipt: %+v", deploymentReceipt)
	}
	address := deploymentReceipt.ContractAddress
	var contract BFTContract
	queryJSON(t, app, "/ide/contracts/"+address, &contract)
	if contract.RuntimeStorage["0x"+strings.Repeat("0", 64)] != "0x"+strings.Repeat("0", 63)+"7" {
		t.Fatalf("constructor state was not committed: %+v", contract.RuntimeStorage)
	}

	callData := "0x7cf5dab0" + strings.Repeat("0", 63) + "5"
	call := IDEContractCallPayload{Address: address, Calldata: callData, IdempotencyKey: "increment-counter-1"}
	call.RequestHash = IDECallRequestHash(call.Address, call.Calldata, call.IdempotencyKey)
	callRaw := mustIDEAction(t, key, ActionIDEContractCall, call, 2)
	callHash := ApplicationActionHash(callRaw)
	commitIDEBlock(t, app, height+1, time.Date(2026, 7, 12, 16, 0, 1, 0, time.UTC), callRaw)

	var callReceipt BFTEVMReceipt
	queryJSON(t, app, "/evm/receipts/"+callHash, &callReceipt)
	if callReceipt.To != address || callReceipt.EncodedResult != "0x"+strings.Repeat("0", 63)+"c" || len(callReceipt.StorageWrites) != 1 || len(callReceipt.Logs) != 1 {
		t.Fatalf("bad call receipt: %+v", callReceipt)
	}
	var logs []BFTEVMLog
	queryJSON(t, app, "/evm/logs", &logs)
	if len(logs) != 1 || logs[0].Address != address || logs[0].TxHash != callHash {
		t.Fatalf("bad committed logs: %+v", logs)
	}
	var staticResult map[string]any
	queryJSON(t, app, "/ide/call/"+address+"/0x06661abd", &staticResult)
	if staticResult["encodedResult"] != "0x"+strings.Repeat("0", 63)+"c" {
		t.Fatalf("static call did not read committed storage: %+v", staticResult)
	}

	restarted, err := NewPersistentApplication(migration, statePath)
	if err != nil {
		t.Fatal(err)
	}
	var restored BFTContract
	queryJSON(t, restarted, "/ide/contracts/"+address, &restored)
	if string(mustJSON(t, restored)) != string(mustJSON(t, contractAfterQuery(t, app, address))) {
		t.Fatal("IDE contract state changed after restart")
	}
	var restoredReceipt BFTEVMReceipt
	queryJSON(t, restarted, "/evm/receipts/"+callHash, &restoredReceipt)
	var restoredLogs []BFTEVMLog
	queryJSON(t, restarted, "/evm/logs", &restoredLogs)
	if !bytes.Equal(mustJSON(t, restoredReceipt), mustJSON(t, callReceipt)) ||
		!bytes.Equal(mustJSON(t, restoredLogs), mustJSON(t, logs)) {
		t.Fatal("IDE receipt or global log changed after restart")
	}

	// Compare the full ABCI response to the original linear lookup before
	// and after restarting, including misses and whitespace normalization.
	for _, instance := range []*Application{app, restarted} {
		for _, id := range []string{deployHash, " " + callHash + "\t", strings.ToUpper(callHash), "", "missing"} {
			want, err := queryPayRecord(&abcitypes.ResponseQuery{Height: height + 1}, id,
				instance.committed.EVMReceipts, func(value BFTEVMReceipt) string { return value.TxHash }, "EVM receipt")
			if err != nil {
				t.Fatal(err)
			}
			got, err := instance.Query(ctx, &abcitypes.RequestQuery{Path: "/evm/receipts/" + id})
			if err != nil {
				t.Fatal(err)
			}
			wantBytes, wantErr := want.Marshal()
			gotBytes, gotErr := got.Marshal()
			if wantErr != nil || gotErr != nil || !bytes.Equal(gotBytes, wantBytes) {
				t.Fatalf("EVM receipt query for %q got %v, want %v", id, got, want)
			}
		}
	}

	staticReads := []struct {
		path, want, caller, log string
	}{
		{path: "/ide/call/" + address + "/0x06661ABD", want: "0x" + strings.Repeat("0", 63) + "c"},
		{path: "/ide/call-as/" + address + "/" + signer + "/0x06661abd", want: "0x" + strings.Repeat("0", 63) + "c", caller: signer},
		{path: "/ide/call-as/" + address + "/invalid/0x06661abd", log: "IDE call requires contract, canonical caller and calldata"},
		{path: "/ide/call/" + address + "/" + callData, log: "bounded IDE call failed: SSTORE is not allowed in local staticcall subset"},
	}
	for _, read := range staticReads {
		req := &abcitypes.RequestQuery{Path: read.path}
		live, err := app.Query(ctx, req)
		if err != nil || live.Height != height+1 {
			t.Fatalf("live static call returned %v %v", live, err)
		}
		if read.log != "" {
			if live.Code != 1 || live.Log != read.log || len(live.Value) != 0 {
				t.Fatalf("unexpected static call rejection: %v", live)
			}
		} else {
			var result struct {
				EncodedResult string `json:"encodedResult"`
				Steps         int    `json:"opcodeStepCount"`
			}
			if live.Code != 0 || json.Unmarshal(live.Value, &result) != nil || result.EncodedResult != read.want || result.Steps <= 0 {
				t.Fatalf("unexpected static call result: %v", live)
			}
			reference := map[string]any{
				"address": address, "encodedResult": read.want, "opcodeStepCount": result.Steps,
				"runtimeMode": chain.BoundedContractRuntimeMode,
			}
			if read.caller != "" {
				reference["caller"] = read.caller
			}
			if want := mustJSON(t, reference); !bytes.Equal(live.Value, want) {
				t.Fatalf("static response JSON changed: got %s want %s", live.Value, want)
			}
		}
		coldRead, err := restarted.Query(ctx, req)
		if err != nil {
			t.Fatal(err)
		}
		liveBytes, liveErr := live.Marshal()
		coldBytes, coldErr := coldRead.Marshal()
		if liveErr != nil || coldErr != nil || !bytes.Equal(liveBytes, coldBytes) {
			t.Fatalf("cold static call response differs for %s", read.path)
		}
		t.Logf("static response sha256=%x", sha256.Sum256(liveBytes))
	}
	if !bytes.Equal(mustJSON(t, restored), mustJSON(t, contractAfterQuery(t, app, address))) ||
		!bytes.Equal(mustJSON(t, restored), mustJSON(t, contractAfterQuery(t, restarted, address))) {
		t.Fatal("static execution changed committed runtime storage")
	}

	// Both compound contract records and missing results retain the exact
	// ABCI shape of the original linear query after cold recovery.
	for _, instance := range []*Application{app, restarted} {
		for _, id := range []string{address, " " + address + "\t", strings.ToUpper(address), "", "missing"} {
			want, err := queryPayRecord(&abcitypes.ResponseQuery{Height: height + 1}, id,
				instance.committed.Contracts, func(value BFTContract) string { return value.Address }, "IDE contract")
			if err != nil {
				t.Fatal(err)
			}
			got, err := instance.Query(ctx, &abcitypes.RequestQuery{Path: "/ide/contracts/" + id})
			if err != nil {
				t.Fatal(err)
			}
			wantBytes, wantErr := want.Marshal()
			gotBytes, gotErr := got.Marshal()
			if wantErr != nil || gotErr != nil || !bytes.Equal(gotBytes, wantBytes) {
				t.Fatalf("IDE contract query for %q got %v, want %v", id, got, want)
			}
		}
	}

	// Each consumer must be sufficient on its own to index receipt hashes.
	logsOnly := restarted.committed
	logsOnly.IDEIdempotency = nil
	if err := validateIDECommittedState(logsOnly); err != nil {
		t.Fatalf("logs without idempotency records: %v", err)
	}
	idempotencyOnly := restarted.committed
	idempotencyOnly.EVMLogs = nil
	// A deployment has an idempotency record, but emits no log.
	idempotencyOnly.EVMReceipts = []BFTEVMReceipt{deploymentReceipt}
	index, ok := ideIdempotencyIndex(idempotencyOnly.IDEIdempotency, IDEIdempotencyID(signer, deploy.IdempotencyKey))
	if !ok {
		t.Fatal("deployment idempotency record missing")
	}
	idempotencyOnly.IDEIdempotency = idempotencyOnly.IDEIdempotency[index : index+1]
	if err := validateIDECommittedState(idempotencyOnly); err != nil {
		t.Fatalf("idempotency record without logs: %v", err)
	}

	missingLogReceipt := logsOnly
	missingLogReceipt.EVMReceipts = []BFTEVMReceipt{deploymentReceipt}
	missingIdempotencyReceipt := idempotencyOnly
	missingIdempotencyReceipt.EVMReceipts = nil
	duplicateReceipts := idempotencyOnly
	duplicateReceipts.EVMReceipts = []BFTEVMReceipt{deploymentReceipt, deploymentReceipt}
	for _, tc := range []struct {
		state CommittedState
		want  string
	}{
		{missingLogReceipt, "committed IDE EVM log has no matching receipt"},
		{missingIdempotencyReceipt, "IDE idempotency record has no receipt"},
		{duplicateReceipts, "committed IDE EVM receipts are not uniquely sorted"},
	} {
		if err := validateIDECommittedState(tc.state); err == nil || err.Error() != tc.want {
			t.Fatalf("receipt association returned %v, want %q", err, tc.want)
		}
	}
	var tamperedState CommittedState
	stateRaw, err := os.ReadFile(statePath)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(stateRaw, &tamperedState); err != nil {
		t.Fatal(err)
	}
	tamperedState.Contracts[0].RuntimeStorage["0x"+strings.Repeat("0", 64)] = "0x" + strings.Repeat("f", 64)
	tamperedRaw, _ := json.Marshal(tamperedState)
	tamperedPath := filepath.Join(t.TempDir(), "tampered-state.json")
	if err := os.WriteFile(tamperedPath, tamperedRaw, 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := NewPersistentApplication(migration, tamperedPath); err == nil {
		t.Fatal("tampered persisted IDE state was accepted")
	}

	conflict := call
	conflict.Calldata = "0x7cf5dab0" + strings.Repeat("0", 63) + "1"
	conflict.RequestHash = IDECallRequestHash(conflict.Address, conflict.Calldata, conflict.IdempotencyKey)
	check, _ := restarted.CheckTx(ctx, &abcitypes.RequestCheckTx{Tx: mustIDEAction(t, key, ActionIDEContractCall, conflict, 3)})
	if check.Code == 0 {
		t.Fatal("conflicting IDE idempotency request was accepted")
	}
	unsupported := IDEContractCallPayload{Address: address, Calldata: "0xffffffff", IdempotencyKey: "unsupported-call"}
	unsupported.RequestHash = IDECallRequestHash(unsupported.Address, unsupported.Calldata, unsupported.IdempotencyKey)
	check, _ = restarted.CheckTx(ctx, &abcitypes.RequestCheckTx{Tx: mustIDEAction(t, key, ActionIDEContractCall, unsupported, 3)})
	if check.Code == 0 {
		t.Fatal("unsupported bounded EVM path was accepted")
	}

	tampered := deploy
	tampered.Source += "\n// tampered"
	tampered.IdempotencyKey = "tampered-deploy"
	tampered.RequestHash = IDEDeployRequestHash(tampered.Name, tampered.Source, tampered.DeployedBytecode, tampered.ConstructorArgs, tampered.IdempotencyKey)
	if _, err := NewSignedApplicationAction(key, 6423, ActionIDEContractDeploy, tampered, 3); err == nil {
		t.Fatal("unpinned source was accepted")
	}

	// Read during a second real contract call. Finalize alone must not
	// publish logs or receipts. After Commit, each response advances with its height.
	second := call
	second.IdempotencyKey = "increment-counter-2"
	second.RequestHash = IDECallRequestHash(second.Address, second.Calldata, second.IdempotencyKey)
	secondRaw := mustIDEAction(t, key, ActionIDEContractCall, second, 3)
	secondHash := ApplicationActionHash(secondRaw)
	unsupportedRaw := mustIDEAction(t, key, ActionIDEContractCall, unsupported, 3)
	lateUnsupportedRaw := mustIDEAction(t, key, ActionIDEContractCall, unsupported, 4)
	stale := second
	stale.IdempotencyKey = "increment-counter-stale-nonce"
	stale.RequestHash = IDECallRequestHash(stale.Address, stale.Calldata, stale.IdempotencyKey)
	staleRaw := mustIDEAction(t, key, ActionIDEContractCall, stale, 3)
	request := &abcitypes.RequestFinalizeBlock{
		Height: height + 2, Time: time.Unix(1783872002, 0).UTC(),
		Txs: [][]byte{unsupportedRaw, secondRaw, staleRaw, lateUnsupportedRaw},
	}
	result, err := app.FinalizeBlock(ctx, request)
	if err != nil || len(result.TxResults) != len(request.Txs) || result.TxResults[1].Code != 0 {
		t.Fatalf("second IDE call failed: %v %v", result, err)
	}
	for _, i := range []int{0, 3} {
		if result.TxResults[i].Code != CodeInvalidTx ||
			!strings.HasPrefix(result.TxResults[i].Log, "bounded IDE execution failed: ") {
			t.Fatalf("unsupported call at index %d has unexpected result: %v", i, result.TxResults[i])
		}
	}
	if result.TxResults[2].Code != CodeInvalidNonce {
		t.Fatalf("stale nonce has unexpected result: %v", result.TxResults[2])
	}
	injected := errors.New("IDE fixture checkpoint write interrupted before rename")
	app.persistenceHooks = &committedPersistenceHooks{beforeRename: func() error { return injected }}
	_, commitErr := app.Commit(ctx, &abcitypes.RequestCommit{})
	app.persistenceHooks = nil
	if !errors.Is(commitErr, injected) {
		t.Fatalf("expected checkpoint interruption, got %v", commitErr)
	}
	afterFailure, err := os.ReadFile(statePath)
	if err != nil || !bytes.Equal(afterFailure, stateRaw) || app.committed.Height != height+1 {
		t.Fatalf("checkpoint or published height changed after failed commit: %v", err)
	}
	logQuery := &abcitypes.RequestQuery{Path: "/evm/logs"}
	receiptQuery := &abcitypes.RequestQuery{Path: "/evm/receipts/ " + secondHash + " "}
	checkReceipt := func(got *abcitypes.ResponseQuery, err error) error {
		if err != nil || got == nil {
			return fmt.Errorf("receipt query failed: %v %v", got, err)
		}
		switch got.Height {
		case height + 1:
			if got.Code != 1 || got.Log != "EVM receipt not found" || len(got.Key) != 0 || len(got.Value) != 0 {
				return fmt.Errorf("pending receipt leaked: %v", got)
			}
		case height + 2:
			var receipt BFTEVMReceipt
			word := "0x" + strings.Repeat("0", 62) + "11"
			if got.Code != 0 || string(got.Key) != secondHash || json.Unmarshal(got.Value, &receipt) != nil ||
				receipt.TxHash != secondHash || receipt.BlockHeight != got.Height || receipt.To != address ||
				receipt.EncodedResult != word || len(receipt.StorageWrites) != 1 || receipt.StorageWrites[0].NewValue != word ||
				len(receipt.Logs) != 1 || receipt.Logs[0].TxHash != secondHash || len(receipt.Logs[0].Topics) == 0 ||
				receipt.AuditHash != bftEVMReceiptAuditHash(receipt) {
				return fmt.Errorf("committed receipt differs: %v", got)
			}
		default:
			return fmt.Errorf("unexpected receipt height: %d", got.Height)
		}
		return nil
	}
	pendingReceipt, err := app.Query(ctx, receiptQuery)
	if err := checkReceipt(pendingReceipt, err); err != nil || pendingReceipt.Height != height+1 {
		t.Fatalf("receipt read before commit failed: %v", err)
	}
	contractQuery := &abcitypes.RequestQuery{Path: "/ide/contracts/" + address}
	contractList := &abcitypes.RequestQuery{Path: "/ide/contracts"}
	staticCallQueries := []*abcitypes.RequestQuery{
		{Path: "/ide/call/" + address + "/0x06661abd"},
		{Path: "/ide/call-as/" + address + "/" + signer + "/0x06661abd"},
	}
	checkStaticCalls := func(application *Application, expectedHeight int64) error {
		for _, req := range staticCallQueries {
			got, err := application.Query(ctx, req)
			if err != nil || got.Code != 0 || (expectedHeight != 0 && got.Height != expectedHeight) {
				return fmt.Errorf("unexpected static call response: %v %v", got, err)
			}
			var result struct {
				EncodedResult string
				Caller        string
			}
			want := "c"
			switch got.Height {
			case height + 1:
			case height + 2:
				want = "11"
			default:
				return fmt.Errorf("unexpected static call height: %d", got.Height)
			}
			var caller string
			if req == staticCallQueries[1] {
				caller = signer
			}
			if err := json.Unmarshal(got.Value, &result); err != nil ||
				result.EncodedResult != "0x"+strings.Repeat("0", 64-len(want))+want || result.Caller != caller {
				return fmt.Errorf("static call returned different storage or caller at height %d: %s (%v)", got.Height, got.Value, err)
			}
		}
		return nil
	}
	if err := checkStaticCalls(app, height+1); err != nil {
		t.Fatal(err)
	}
	checkContract := func(detail bool, got *abcitypes.ResponseQuery, err error) error {
		if err != nil || got.Code != 0 {
			return fmt.Errorf("contract read failed: %v %v", got, err)
		}
		var value BFTContract
		if detail {
			if string(got.Key) != address {
				return fmt.Errorf("unexpected contract detail key: %q", got.Key)
			}
			if err := json.Unmarshal(got.Value, &value); err != nil {
				return err
			}
		} else {
			var values []BFTContract
			if len(got.Key) != 0 || json.Unmarshal(got.Value, &values) != nil || len(values) != 1 {
				return fmt.Errorf("unexpected contract list: %v", got)
			}
			value = values[0]
		}
		wantHash, wantStorage := callHash, "c"
		switch got.Height {
		case height + 1:
		case height + 2:
			wantHash, wantStorage = secondHash, "11"
		default:
			return fmt.Errorf("unexpected contract response height %d", got.Height)
		}
		slot := "0x" + strings.Repeat("0", 64)
		wantWord := "0x" + strings.Repeat("0", 64-len(wantStorage)) + wantStorage
		if value.Address != address || value.LastUpdatedHeight != got.Height || value.LastCallTxHash != wantHash ||
			value.RuntimeStorage[slot] != wantWord || len(value.ConstructorArgs) != 1 || value.ConstructorArgs[0] != "7" {
			return fmt.Errorf("contract storage or metadata differs at height %d: %+v", got.Height, value)
		}
		return nil
	}
	contractPending, err := app.Query(ctx, contractQuery)
	if err := checkContract(true, contractPending, err); err != nil || contractPending.Height != height+1 {
		t.Fatalf("pending contract changes leaked: %v", err)
	}
	listPending, err := app.Query(ctx, contractList)
	if err := checkContract(false, listPending, err); err != nil || listPending.Height != height+1 {
		t.Fatalf("pending contract list changed: %v", err)
	}
	firstJSON := mustJSON(t, logs)
	pending, err := app.Query(ctx, logQuery)
	if err != nil || pending.Height != height+1 || !bytes.Equal(pending.Value, firstJSON) {
		t.Fatalf("pending IDE logs leaked: %v %v", pending, err)
	}
	firstRead := make(chan struct{})
	stop := make(chan struct{})
	var readers sync.WaitGroup
	readers.Go(func() {
		defer func() {
			select {
			case <-firstRead:
			default:
				close(firstRead)
			}
		}()
		for {
			if err := checkReceipt(app.Query(ctx, receiptQuery)); err != nil {
				t.Error(err)
				return
			}
			if err := checkStaticCalls(app, 0); err != nil {
				t.Error(err)
				return
			}
			for _, query := range []*abcitypes.RequestQuery{contractQuery, contractList} {
				contract, err := app.Query(ctx, query)
				if err := checkContract(query == contractQuery, contract, err); err != nil {
					t.Error(err)
					return
				}
			}
			got, err := app.Query(ctx, logQuery)
			if err != nil || got.Code != 0 {
				t.Errorf("concurrent log read failed: %v %v", got, err)
				return
			}
			switch got.Height {
			case height + 1:
				if !bytes.Equal(got.Value, firstJSON) {
					t.Errorf("old height returned different logs: %s", got.Value)
					return
				}
			case height + 2:
				var current []BFTEVMLog
				if err := json.Unmarshal(got.Value, &current); err != nil || len(current) != 2 ||
					!bytes.Equal(mustJSON(t, current[:1]), firstJSON) || current[1].TxHash != secondHash ||
					current[1].BlockHeight != got.Height || !strings.EqualFold(current[1].Address, address) ||
					len(current[1].Topics) == 0 {
					t.Errorf("new height returned different logs: %v", got)
					return
				}
			default:
				t.Errorf("unexpected log height: %d", got.Height)
				return
			}
			select {
			case <-firstRead:
			default:
				close(firstRead)
			}
			select {
			case <-stop:
				return
			default:
			}
		}
	})
	<-firstRead
	_, commitErr = app.Commit(ctx, &abcitypes.RequestCommit{})
	close(stop)
	readers.Wait()
	if commitErr != nil {
		t.Fatal(commitErr)
	}
	committed, err := app.Query(ctx, logQuery)
	if err != nil || committed.Code != 0 || committed.Height != height+2 {
		t.Fatalf("log height did not advance: %v %v", committed, err)
	}
	var newLogs []BFTEVMLog
	if err := json.Unmarshal(committed.Value, &newLogs); err != nil || len(newLogs) != 2 ||
		newLogs[1].TxHash != secondHash || !bytes.Equal(mustJSON(t, newLogs[:1]), firstJSON) {
		t.Fatalf("committed log projection differs: %v %v", committed, err)
	}
	cold, err := NewPersistentApplication(migration, statePath)
	if err != nil {
		t.Fatal(err)
	}
	committedReceipt, err := app.Query(ctx, receiptQuery)
	if err := checkReceipt(committedReceipt, err); err != nil || committedReceipt.Height != height+2 {
		t.Fatalf("receipt read after commit failed: %v", err)
	}
	coldReceipt, err := cold.Query(ctx, receiptQuery)
	if err := checkReceipt(coldReceipt, err); err != nil || coldReceipt.Height != height+2 {
		t.Fatalf("receipt read after recovery failed: %v", err)
	}
	pendingReceiptBytes, pendingReceiptErr := pendingReceipt.Marshal()
	committedReceiptBytes, committedReceiptErr := committedReceipt.Marshal()
	coldReceiptBytes, coldReceiptErr := coldReceipt.Marshal()
	if pendingReceiptErr != nil || committedReceiptErr != nil || coldReceiptErr != nil ||
		!bytes.Equal(committedReceiptBytes, coldReceiptBytes) {
		t.Fatal("receipt response differs after recovery")
	}
	t.Logf("EVM receipt response SHA-256 pending=%x committed=%x",
		sha256.Sum256(pendingReceiptBytes), sha256.Sum256(committedReceiptBytes))
	finalizeBytes, err := result.Marshal()
	if err != nil {
		t.Fatal(err)
	}
	checkpointBytes, err := os.ReadFile(statePath)
	if err != nil {
		t.Fatal(err)
	}
	signerIndex, found := accountIndex(cold.committed.Accounts, signer)
	if !found || cold.committed.Accounts[signerIndex].Nonce != 3 ||
		cold.committed.Accounts[signerIndex].Balance != 100-3*SignedActionFeeYNXT {
		t.Fatal("a rejected IDE action changed the cold account's nonce or balance")
	}
	t.Logf("IDE candidate SHA-256 finalize=%x checkpoint=%x app-hash=%x",
		sha256.Sum256(finalizeBytes), sha256.Sum256(checkpointBytes), result.AppHash)
	if err := checkStaticCalls(cold, height+2); err != nil {
		t.Fatal(err)
	}
	finalContract, err := app.Query(ctx, contractQuery)
	if err := checkContract(true, finalContract, err); err != nil || finalContract.Height != height+2 {
		t.Fatalf("committed contract read failed: %v", err)
	}
	coldContract, err := cold.Query(ctx, contractQuery)
	if err := checkContract(true, coldContract, err); err != nil || coldContract.Height != finalContract.Height ||
		!bytes.Equal(coldContract.Value, finalContract.Value) {
		t.Fatalf("cold contract response differs: %v", err)
	}
	finalList, err := app.Query(ctx, contractList)
	if err := checkContract(false, finalList, err); err != nil || finalList.Height != height+2 {
		t.Fatalf("committed contract list failed: %v", err)
	}
	coldList, err := cold.Query(ctx, contractList)
	if err := checkContract(false, coldList, err); err != nil || coldList.Height != finalList.Height ||
		!bytes.Equal(coldList.Value, finalList.Value) {
		t.Fatalf("cold contract list differs: %v", err)
	}
	coldLogs, err := cold.Query(ctx, logQuery)
	if err != nil || coldLogs.Height != committed.Height || coldLogs.Code != committed.Code ||
		!bytes.Equal(coldLogs.Value, committed.Value) {
		t.Fatalf("cold log projection differs: %v %v", coldLogs, err)
	}
}

func TestBoundedIDEStateIsDeterministicAcrossFourApplicationsAndDuplicateNonce(t *testing.T) {
	key := deterministicPrivateKey(102)
	signer := mustNativeAddress(t, key)
	devnet := chain.NewDevnet(chain.DefaultNetworkConfig("testnet"))
	if _, err := devnet.Faucet(signer, 100); err != nil {
		t.Fatal(err)
	}
	devnet.ProduceBlock()
	migration, err := devnet.ExportConsensusMigrationState()
	if err != nil {
		t.Fatal(err)
	}
	source, bytecode := boundedContractFixture(t, "SampleEVMWriteCounter")
	deploy := IDEContractDeployPayload{Name: "SampleEVMWriteCounter", Source: source, DeployedBytecode: bytecode, ConstructorArgs: []string{"1"}, IdempotencyKey: "four-app-deploy"}
	deploy.RequestHash = IDEDeployRequestHash(deploy.Name, deploy.Source, deploy.DeployedBytecode, deploy.ConstructorArgs, deploy.IdempotencyKey)
	deployRaw := mustIDEAction(t, key, ActionIDEContractDeploy, deploy, 1)
	address := ideContractAddress(signer, ApplicationActionHash(deployRaw))
	call := IDEContractCallPayload{Address: address, Calldata: "0x7cf5dab0" + strings.Repeat("0", 63) + "2", IdempotencyKey: "four-app-call"}
	call.RequestHash = IDECallRequestHash(call.Address, call.Calldata, call.IdempotencyKey)
	callRaw := mustIDEAction(t, key, ActionIDEContractCall, call, 2)
	blockTime := time.Date(2026, 7, 12, 17, 0, 0, 0, time.UTC)
	var expectedHash string
	var expectedState []byte
	for i := 0; i < 4; i++ {
		app, err := NewApplication(migration)
		if err != nil {
			t.Fatal(err)
		}
		commitIDEBlock(t, app, int64(migration.Height)+1, blockTime, deployRaw)
		height := int64(migration.Height) + 2
		finalized, err := app.FinalizeBlock(context.Background(), &abcitypes.RequestFinalizeBlock{Height: height, Time: blockTime.Add(time.Second), Txs: [][]byte{callRaw, callRaw}})
		if err != nil || len(finalized.TxResults) != 2 || finalized.TxResults[0].Code != 0 || finalized.TxResults[1].Code == 0 {
			t.Fatalf("duplicate nonce was not isolated: %+v %v", finalized, err)
		}
		if _, err := app.Commit(context.Background(), &abcitypes.RequestCommit{}); err != nil {
			t.Fatal(err)
		}
		var state CommittedState
		queryJSON(t, app, "/state", &state)
		if len(state.EVMLogs) != 1 || state.Accounts[accountPosition(t, state.Accounts, signer)].Nonce != 2 {
			t.Fatalf("duplicate nonce changed IDE state twice: %+v", state)
		}
		encoded := mustJSON(t, state)
		if i == 0 {
			expectedHash, expectedState = state.AppHash, encoded
		} else if state.AppHash != expectedHash || string(encoded) != string(expectedState) {
			t.Fatal("four applications produced different committed IDE state")
		}
	}
}

func accountPosition(t *testing.T, accounts []chain.ConsensusAccount, address string) int {
	t.Helper()
	for i := range accounts {
		if accounts[i].Address == address {
			return i
		}
	}
	t.Fatal("account not found")
	return -1
}

func commitIDEBlock(t *testing.T, app *Application, height int64, blockTime time.Time, payload []byte) {
	t.Helper()
	ctx := context.Background()
	proposal, err := app.ProcessProposal(ctx, &abcitypes.RequestProcessProposal{Height: height, Time: blockTime, Txs: [][]byte{payload}})
	if err != nil || proposal.Status != abcitypes.ResponseProcessProposal_ACCEPT {
		t.Fatalf("IDE proposal failed: %+v %v", proposal, err)
	}
	finalized, err := app.FinalizeBlock(ctx, &abcitypes.RequestFinalizeBlock{Height: height, Time: blockTime, Txs: [][]byte{payload}})
	if err != nil || len(finalized.TxResults) != 1 || finalized.TxResults[0].Code != 0 || len(finalized.TxResults[0].Events) != 1 || finalized.TxResults[0].Events[0].Type != "ynx.ide_contract" {
		t.Fatalf("IDE finalize failed: %+v %v", finalized, err)
	}
	if _, err := app.Commit(ctx, &abcitypes.RequestCommit{}); err != nil {
		t.Fatal(err)
	}
}

func boundedContractFixture(t *testing.T, name string) (string, string) {
	t.Helper()
	sourcePath := filepath.Join("..", "..", "contracts", "devtools", name+".sol")
	artifactPath := filepath.Join("..", "..", "artifacts", "contracts", "devtools", name+".sol", name+".json")
	source, err := os.ReadFile(sourcePath)
	if err != nil {
		t.Fatal(err)
	}
	artifactRaw, err := os.ReadFile(artifactPath)
	if err != nil {
		t.Fatal(err)
	}
	var artifact struct {
		DeployedBytecode string `json:"deployedBytecode"`
	}
	if err := json.Unmarshal(artifactRaw, &artifact); err != nil {
		t.Fatal(err)
	}
	return strings.TrimSpace(string(source)), strings.ToLower(artifact.DeployedBytecode)
}

func mustIDEAction(t *testing.T, key *secp256k1.PrivateKey, action string, input any, nonce uint64) []byte {
	t.Helper()
	tx, err := NewSignedApplicationAction(key, 6423, action, input, nonce)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := EncodeSignedApplicationAction(tx)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func contractAfterQuery(t *testing.T, app *Application, address string) BFTContract {
	t.Helper()
	var value BFTContract
	queryJSON(t, app, "/ide/contracts/"+address, &value)
	return value
}
