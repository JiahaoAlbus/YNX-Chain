//go:build unix

package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
	cmtconfig "github.com/cometbft/cometbft/config"
	"github.com/cometbft/cometbft/p2p"
	rpcclient "github.com/cometbft/cometbft/rpc/client"
	rpchttp "github.com/cometbft/cometbft/rpc/client/http"
	"github.com/decred/dcrd/dcrec/secp256k1/v4"
	"github.com/decred/dcrd/dcrec/secp256k1/v4/ecdsa"
)

func TestBootstrapCometProcessMigratedContractColdRead(t *testing.T) {
	binary := buildLoopbackCometTestTool(t, "YNX_COMET_STARTUP_TEST_BINARY", "ynx-comet", ".")
	t.Run("classic", func(t *testing.T) { testMigratedContractColdRead(t, binary, "") })
	t.Run("account-pq", func(t *testing.T) {
		gateway := buildLoopbackCometTestTool(t, "YNX_BFT_GATEWAY_STARTUP_TEST_BINARY", "ynx-bft-gatewayd", "../ynx-bft-gatewayd")
		testMigratedContractColdRead(t, binary, gateway)
	})
}

func testMigratedContractColdRead(t *testing.T, binary, gatewayBinary string) {
	t.Helper()
	accountPQ := gatewayBinary != ""
	const name = "SampleEVMWriteCounter"
	source, err := os.ReadFile(filepath.Join("..", "..", "contracts", "devtools", name+".sol"))
	if err != nil {
		t.Fatal(err)
	}
	const slot = "0x" + "0000000000000000000000000000000000000000000000000000000000000000"
	word := func(digits string) string { return slot[:len(slot)-len(digits)] + digits }
	var address, sourceTxHash string
	var signer *ynxbatch.PrivateKey
	classic := secp256k1.PrivKeyFromBytes(bytes.Repeat([]byte{63}, 32))
	defer classic.Zero()
	f := newCometJournalFixtureWithAccountPQ(t, false, func(d *chain.Devnet, owner string) {
		contract, deployment, err := d.DeployContractWithArgs(owner, name, strings.TrimSpace(string(source)), []string{"7"})
		if err != nil {
			t.Fatal(err)
		}
		address, sourceTxHash = contract.Address, deployment.Hash
		if _, _, err := d.ExecuteContract(owner, address, "0x7cf5dab0"+word("5")[2:]); err != nil {
			t.Fatal(err)
		}
		d.ProduceBlock()
		if accountPQ {
			signer = registerMigratedContractPQOwner(t, d, owner, classic)
		}
	})
	original := f.migration.Runtime.Contracts[address]
	if len(f.migration.ContractMaterials) != 1 || original.RuntimeStorage[slot] != word("c") {
		t.Fatal("fixture requires the actual compiler material and original executed storage")
	}

	const layout = "block-journal"
	config, options := bootstrapStartupFixtureWithHRS(t, f, layout, false)
	reserved, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	config.RPC.ListenAddress = "tcp://" + reserved.Addr().String()
	if err := reserved.Close(); err != nil {
		t.Fatal(err)
	}
	config.P2P.ListenAddress = "tcp://127.0.0.1:0"
	config.P2P.PersistentPeers, config.P2P.Seeds = "", ""
	config.Consensus.CreateEmptyBlocks = false
	config.Consensus.TimeoutCommit = 100 * time.Millisecond
	config.LogLevel = "error"
	cmtconfig.WriteConfigFile(filepath.Join(config.RootDir, "config", "config.toml"), config)
	client, err := rpchttp.New(config.RPC.ListenAddress, "/websocket")
	if err != nil {
		t.Fatal(err)
	}
	args := []string{"start", "--home", config.RootDir, "--migration-state", options.migration,
		"--abci-state", options.state, "--abci-state-layout", layout,
		"--consensus-genesis-sha256", options.genesisHash, "--original-genesis-hash", options.originalGenesisHash,
		"--bound-migration-state-hash", options.migrationHash}
	sourceFiles := make(map[string][sha256.Size]byte)
	for _, path := range []string{options.migration, config.GenesisFile()} {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		sourceFiles[path] = sha256.Sum256(raw)
	}

	t.Chdir(t.TempDir())
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	t.Cleanup(cancel)
	stop := startLoopbackCometProcess(t, ctx, binary, args, client)
	initialHeight, initialAppHash := waitLoopbackCometInitialCommit(t, ctx, client, f.doc.InitialHeight)

	paths := []string{
		"/ide/contracts/" + address, "/ide/call/" + address + "/0x06661abd",
		"/ide/source/" + address, "/migration/transactions/" + sourceTxHash,
		"/accounts/" + f.owner,
	}
	read := func(height int64, storage, callHash string, callHeight int64) ([][]byte, chain.ConsensusAccount) {
		t.Helper()
		readPaths := paths
		if callHash != "" {
			readPaths = append(readPaths, "/evm/receipts/"+callHash)
		}
		raw := make([][]byte, len(readPaths))
		for i, path := range readPaths {
			result, err := client.ABCIQueryWithOptions(ctx, path, nil, rpcclient.ABCIQueryOptions{Height: height})
			if err != nil || result == nil || result.Response.Code != 0 || result.Response.Height != height {
				t.Fatalf("query %s at %d: %+v, %v", path, height, result, err)
			}
			raw[i] = result.Response.Value
		}
		var live consensus.BFTContract
		var call struct{ EncodedResult, SourceAnchor string }
		var provenance struct {
			chain.ContractArtifact
			SourceAnchor string
		}
		var deployment chain.Transaction
		var account chain.ConsensusAccount
		for i, target := range []any{&live, &call, &provenance, &deployment, &account} {
			if err := json.Unmarshal(raw[i], target); err != nil {
				t.Fatalf("decode original %s: %v", paths[i], err)
			}
		}
		if live.Address != address || live.SourceAnchor != f.migration.StateHash ||
			live.DeployedBytecodeHash != original.DeployedBytecodeHash || live.RuntimeStorage[slot] != storage ||
			live.LastCallTxHash != callHash || live.LastUpdatedHeight != callHeight || live.TxHash != "" || live.BlockHeight != 0 ||
			call.EncodedResult != storage || call.SourceAnchor != live.SourceAnchor ||
			provenance.SourceAnchor != live.SourceAnchor || provenance.RuntimeStorage[slot] != word("c") ||
			provenance.ArtifactHash != original.ArtifactHash || deployment.To != address || deployment.Hash != sourceTxHash ||
			account.Address != f.owner {
			t.Fatalf("migrated contract observation differs at height %d", height)
		}
		if callHash != "" {
			var receipt consensus.BFTEVMReceipt
			if err := json.Unmarshal(raw[len(paths)], &receipt); err != nil || receipt.TxHash != callHash ||
				receipt.BlockHeight != callHeight || receipt.From != f.owner || receipt.To != address ||
				receipt.Action != consensus.ActionIDEContractCall || receipt.Status != "success" {
				t.Fatalf("committed contract update receipt differs at height %d: %v", height, err)
			}
		}
		return raw, account
	}
	executionStatePath := consensus.PQContractExecutionStatePath + address
	readExecutionState := func(height int64, appHash []byte) (consensus.PQContractExecutionState, []byte) {
		t.Helper()
		result, err := client.ABCIQueryWithOptions(ctx, executionStatePath, nil, rpcclient.ABCIQueryOptions{Height: height})
		if err != nil || result == nil || result.Response.Code != 0 || result.Response.Height != height || string(result.Response.Key) != address {
			t.Fatalf("query committed PQ contract execution state at %d: %+v, %v", height, result, err)
		}
		var state consensus.PQContractExecutionState
		if err := json.Unmarshal(result.Response.Value, &state); err != nil || state.Height != height ||
			state.AppHash != hex.EncodeToString(appHash) || state.NativeGenesisHash != f.migration.OriginalGenesisHash ||
			state.Target != address || state.Name != name || state.SourceHash != original.SourceHash ||
			state.CompilerConfigHash != original.CompilerConfigHash || state.DeployedBytecodeHash != original.DeployedBytecodeHash ||
			state.ExpectedStorageCommitment == "" {
			t.Fatalf("committed PQ execution-state identity differs at height %d: %v", height, err)
		}
		return state, result.Response.Value
	}
	checkUnavailable := func(path string, options rpcclient.ABCIQueryOptions, data []byte, want string) {
		t.Helper()
		result, err := client.ABCIQueryWithOptions(ctx, path, data, options)
		if err != nil || result == nil || result.Response.Code != 1 || result.Response.Log != want ||
			len(result.Response.Value) != 0 || len(result.Response.Key) != 0 {
			t.Fatalf("unavailable execution state returned unexpected evidence: %+v, %v", result, err)
		}
	}
	initial, before := read(initialHeight, word("c"), "", 0)
	calldata := "0x7cf5dab0" + word("3")[2:]
	fee := int64(consensus.SignedActionFeeYNXT)
	var wire []byte
	var firstExecution consensus.PQContractExecutionState
	if accountPQ {
		firstExecution, _ = readExecutionState(initialHeight, initialAppHash)
		nodeKey, err := p2p.LoadNodeKey(config.NodeKeyFile())
		if err != nil {
			t.Fatal(err)
		}
		nodeID := string(nodeKey.ID())
		clear(nodeKey.PrivKey.Bytes())
		checkMigratedContractGatewayRefusal(t, ctx, client, gatewayBinary, config.RPC.ListenAddress, address,
			nodeID, options.originalGenesisHash, options.genesisHash, options.migrationHash)
		wire = migratedContractPQUpdate(t, f.migration, f.owner, signer, firstExecution, calldata, before.Nonce+1)
		fee = int64(ynxauth.ContractExecuteFee)
	} else {
		checkUnavailable(executionStatePath, rpcclient.ABCIQueryOptions{Height: initialHeight}, nil,
			"PQ contract execution state is unavailable before account PQ admission")
		payload := consensus.IDEContractCallPayload{Address: address, Calldata: calldata, IdempotencyKey: "loopback-migrated-contract-update"}
		payload.RequestHash = consensus.IDECallRequestHash(payload.Address, payload.Calldata, payload.IdempotencyKey)
		signed, err := consensus.NewSignedApplicationAction(classic, f.migration.Network.ChainID, consensus.ActionIDEContractCall, payload, before.Nonce+1)
		if err != nil {
			t.Fatal(err)
		}
		wire, err = consensus.EncodeSignedApplicationAction(signed)
		if err != nil {
			t.Fatal(err)
		}
	}
	checkpoint := commitLoopbackCometTx(t, ctx, client, wire, initialHeight+1)
	actionHash := consensus.SignedTransactionHash(wire)
	updated, after := read(checkpoint.applicationHeight, word("f"), actionHash, checkpoint.blockHeight)
	if after.Balance != before.Balance-fee || after.Nonce != before.Nonce+1 ||
		!bytes.Equal(updated[2], initial[2]) || !bytes.Equal(updated[3], initial[3]) {
		t.Fatal("committed update did not charge one fee or preserve original deployment evidence")
	}
	var updatedExecutionBytes []byte
	if accountPQ {
		committed, raw := readExecutionState(checkpoint.applicationHeight, checkpoint.appHash)
		if committed.ExpectedStorageCommitment == firstExecution.ExpectedStorageCommitment {
			t.Fatal("executed PQ action left the signable commitment unchanged")
		}
		updatedExecutionBytes = raw
		const heightError = "PQ contract execution state requires the explicit current committed height without data or proof"
		checkUnavailable(executionStatePath, rpcclient.ABCIQueryOptions{Height: initialHeight}, nil,
			heightError)
		checkUnavailable(executionStatePath, rpcclient.ABCIQueryOptions{Height: checkpoint.applicationHeight, Prove: true},
			nil, heightError)
		checkUnavailable(executionStatePath, rpcclient.ABCIQueryOptions{Height: checkpoint.applicationHeight},
			[]byte{1}, heightError)
		checkUnavailable(consensus.PQContractExecutionStatePath+"0xffffffffffffffffffffffffffffffffffffffff",
			rpcclient.ABCIQueryOptions{Height: checkpoint.applicationHeight}, nil, "PQ contract target does not exist")
	}

	stop()
	journal, err := os.ReadFile(options.state)
	if err != nil || len(journal) == 0 {
		t.Fatalf("read committed application journal: %v", err)
	}
	stopCold := startLoopbackCometProcess(t, ctx, binary, args, client)
	height, appHash := waitLoopbackCometInitialCommit(t, ctx, client, checkpoint.applicationHeight)
	restored, coldAccount := read(height, word("f"), actionHash, checkpoint.blockHeight)
	if height != checkpoint.applicationHeight || !bytes.Equal(appHash, checkpoint.appHash) {
		t.Fatal("cold Comet changed the committed application checkpoint")
	}
	for i, raw := range updated {
		if !bytes.Equal(raw, restored[i]) {
			t.Fatalf("cold Comet changed response %d at height %d", i+1, height)
		}
	}
	afterRestart, err := os.ReadFile(options.state)
	if err != nil || !bytes.Equal(journal, afterRestart) {
		t.Fatalf("cold reads changed the committed block journal: %v", err)
	}
	for path, digest := range sourceFiles {
		raw, err := os.ReadFile(path)
		if err != nil || sha256.Sum256(raw) != digest {
			t.Fatalf("normal startup changed original %s: %v", filepath.Base(path), err)
		}
	}
	t.Logf("loopback migrated contract source height=%d update height=%d cold application height=%d appHash=%x journalSHA256=%x",
		f.migration.Height, checkpoint.blockHeight, height, appHash, sha256.Sum256(journal))
	if accountPQ {
		coldPrestate, raw := readExecutionState(height, appHash)
		if !bytes.Equal(raw, updatedExecutionBytes) {
			t.Fatal("cold restart changed the signable committed PQ execution state")
		}
		// A fresh action from the cold prestate proves both recovered authority
		// and recovered storage are usable for the next committed operation.
		next := migratedContractPQUpdate(t, f.migration, f.owner, signer, coldPrestate, "0x7cf5dab0"+word("1")[2:], coldAccount.Nonce+1)
		nextHash := consensus.SignedTransactionHash(next)
		if nextHash == actionHash {
			t.Fatal("cold continuation must create a new original PQ action")
		}
		nextCheckpoint := commitLoopbackCometTx(t, ctx, client, next, height+1)
		continued, nextAccount := read(nextCheckpoint.applicationHeight, word("10"), nextHash, nextCheckpoint.blockHeight)
		if nextAccount.Balance != coldAccount.Balance-fee || nextAccount.Nonce != coldAccount.Nonce+1 ||
			!bytes.Equal(continued[2], initial[2]) || !bytes.Equal(continued[3], initial[3]) {
			t.Fatal("post-restart PQ action did not preserve provenance or charge one fee and nonce")
		}
		t.Logf("fresh post-restart PQ call committed at %d with application height %d",
			nextCheckpoint.blockHeight, nextCheckpoint.applicationHeight)
	}
	stopCold()
}

func checkMigratedContractGatewayRefusal(t *testing.T, ctx context.Context, comet *rpchttp.HTTP, binary, cometRPC, target, nodeID, nativeGenesis, cometGenesis, migrationHash string) {
	t.Helper()
	rpc := strings.Replace(cometRPC, "tcp://", "http://", 1)
	check := func(gateway *loopbackWalletGateway, status int, message string) {
		t.Helper()
		observed, err := comet.Status(ctx)
		if err != nil || observed.SyncInfo.CatchingUp || observed.SyncInfo.LatestBlockHeight <= 0 || string(observed.NodeInfo.ID()) != nodeID {
			t.Fatalf("local observer's test Comet identity or height unavailable: %+v %v", observed, err)
		}
		url := strings.TrimSuffix(gateway.endpoint, "/evm") + "/ide/contracts/" + target + "/pq-execution-state?height=" + strconv.FormatInt(observed.SyncInfo.LatestBlockHeight, 10)
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		if err != nil {
			t.Fatal(err)
		}
		reply, err := gateway.client.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		defer reply.Body.Close()
		var failure map[string]string
		if err := json.NewDecoder(reply.Body).Decode(&failure); err != nil || reply.StatusCode != status ||
			reply.Header.Get("Cache-Control") != "no-store" || len(failure) != 1 || failure["error"] != message {
			t.Fatalf("normal Gateway refusal changed at Comet height %d on %s: HTTP %d body=%v err=%v",
				observed.SyncInfo.LatestBlockHeight, observed.NodeInfo.Network, reply.StatusCode, failure, err)
		}
		t.Logf("normal Gateway controlled observation refused: HTTP %d %s", status, message)
	}
	check(startLoopbackWalletGateway(t, ctx, binary, rpc), http.StatusServiceUnavailable,
		"operator PQ contract observation is not configured")
	check(startLoopbackWalletGateway(t, ctx, binary, rpc,
		"-pq-observer-node-id", nodeID, "-pq-observer-native-genesis", nativeGenesis,
		"-pq-observer-comet-genesis", cometGenesis, "-pq-observer-migration-state", migrationHash),
		http.StatusBadGateway, "expected 4 CometBFT validators, got 1")
}

func registerMigratedContractPQOwner(t *testing.T, d *chain.Devnet, owner string, classic *secp256k1.PrivateKey) *ynxbatch.PrivateKey {
	t.Helper()
	nextHeight := d.LatestHeight() + 1
	if err := d.EnableAccountPQ(nextHeight); err != nil {
		t.Fatal(err)
	}
	migration, err := d.ExportConsensusMigrationState()
	if err != nil {
		t.Fatal(err)
	}
	network, err := hex.DecodeString(migration.OriginalGenesisHash)
	if err != nil {
		t.Fatal(err)
	}
	signer, public, err := ynxbatch.KeyGen()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(signer.Destroy)
	account, ok := d.Account(owner)
	if !ok {
		t.Fatal("synthetic owner missing from original source")
	}
	intent := ynxauth.RegistrationIntent{ChainID: network, Owner: owner, PKA: public.PKA, PKB: public.PKB,
		NewRevision: 1, LedgerNonce: account.Nonce + 1, ActivateAt: nextHeight + 1}
	message, err := intent.SigningBytes()
	if err != nil {
		t.Fatal(err)
	}
	proof, err := ynxbatch.BatchSign(signer, ynxbatch.Metadata{ChainID: network, Owner: owner, Purpose: ynxauth.MigrationPurpose},
		[][]byte{message}, ynxbatch.SignOptions{Optimized: true})
	if err != nil {
		t.Fatal(err)
	}
	defer proof.Discard()
	whole, err := proof.WholeWire()
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(message)
	registration, err := (ynxauth.Migration{Intent: intent, NewKeyProof: whole, ClassicPublicKey: classic.PubKey().SerializeCompressed(),
		ClassicSignature: ecdsa.Sign(classic, digest[:]).Serialize()}).Encode()
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := d.SubmitAccountMigration(registration); err != nil {
		t.Fatal(err)
	}
	d.ProduceBlock()
	return signer
}

func migratedContractPQUpdate(t *testing.T, migration chain.ConsensusMigrationState, owner string, signer *ynxbatch.PrivateKey, prestate consensus.PQContractExecutionState, calldata string, nonce uint64) []byte {
	t.Helper()
	const kind = ynxauth.ActionContractExecute
	payload, err := ynxauth.EncodeActionPayload(kind, ynxauth.ContractExecutePayload{
		Name: prestate.Name, Target: prestate.Target, SourceHash: prestate.SourceHash,
		CompilerConfigHash: prestate.CompilerConfigHash, DeployedBytecodeHash: prestate.DeployedBytecodeHash,
		ExpectedStorageCommitment: prestate.ExpectedStorageCommitment, Calldata: calldata,
	})
	if err != nil {
		t.Fatal(err)
	}
	network := migration.AccountPolicy.NetworkID
	action := ynxauth.Action{ChainID: network, NativeChainID: uint64(migration.Network.ChainID), Owner: owner, Kind: kind,
		Payload: payload, Nonce: nonce, Fee: ynxauth.ContractExecuteFee}
	message, err := action.SigningBytes()
	if err != nil {
		t.Fatal(err)
	}
	batch, err := ynxbatch.BatchSign(signer, ynxbatch.Metadata{ChainID: network, Owner: owner, Purpose: ynxauth.TransactionPurpose},
		[][]byte{message}, ynxbatch.SignOptions{Optimized: true})
	if err != nil {
		t.Fatal(err)
	}
	defer batch.Discard()
	member, err := ynxbatch.Extract(batch, 0)
	if err != nil {
		t.Fatal(err)
	}
	original, err := ynxbatch.EncodeMember(member)
	if err != nil {
		t.Fatal(err)
	}
	wire, err := consensus.EncodePQContractTransaction(original, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	return wire
}
