//go:build unix

package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	cmtconfig "github.com/cometbft/cometbft/config"
	rpcclient "github.com/cometbft/cometbft/rpc/client"
	rpchttp "github.com/cometbft/cometbft/rpc/client/http"
	"github.com/decred/dcrd/dcrec/secp256k1/v4"
)

func TestBootstrapCometProcessMigratedContractColdRead(t *testing.T) {
	const name = "SampleEVMWriteCounter"
	source, err := os.ReadFile(filepath.Join("..", "..", "contracts", "devtools", name+".sol"))
	if err != nil {
		t.Fatal(err)
	}
	const slot = "0x" + "0000000000000000000000000000000000000000000000000000000000000000"
	word := func(digit string) string { return slot[:len(slot)-1] + digit }
	var address, sourceTxHash string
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
	})
	original := f.migration.Runtime.Contracts[address]
	if len(f.migration.ContractMaterials) != 1 || original.RuntimeStorage[slot] != word("c") {
		t.Fatal("fixture requires the actual compiler material and original executed storage")
	}

	binary := buildLoopbackCometTestTool(t, "YNX_COMET_STARTUP_TEST_BINARY", "ynx-comet", ".")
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
	initialHeight, _ := waitLoopbackCometInitialCommit(t, ctx, client, f.doc.InitialHeight)

	paths := []string{
		"/ide/contracts/" + address, "/ide/call/" + address + "/0x06661abd",
		"/ide/source/" + address, "/migration/transactions/" + sourceTxHash,
		"/accounts/" + f.owner,
	}
	read := func(height int64, storage, callHash string, callHeight int64) ([][]byte, chain.ConsensusAccount) {
		t.Helper()
		raw := make([][]byte, len(paths))
		for i, path := range paths {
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
		return raw, account
	}
	initial, before := read(initialHeight, word("c"), "", 0)
	payload := consensus.IDEContractCallPayload{Address: address, Calldata: "0x7cf5dab0" + word("3")[2:], IdempotencyKey: "loopback-migrated-contract-update"}
	payload.RequestHash = consensus.IDECallRequestHash(payload.Address, payload.Calldata, payload.IdempotencyKey)
	key := secp256k1.PrivKeyFromBytes(bytes.Repeat([]byte{63}, 32))
	defer key.Zero()
	signed, err := consensus.NewSignedApplicationAction(key, f.migration.Network.ChainID, consensus.ActionIDEContractCall, payload, before.Nonce+1)
	if err != nil {
		t.Fatal(err)
	}
	wire, err := consensus.EncodeSignedApplicationAction(signed)
	if err != nil {
		t.Fatal(err)
	}
	checkpoint := commitLoopbackCometTx(t, ctx, client, wire, initialHeight+1)
	actionHash := consensus.ApplicationActionHash(wire)
	updated, after := read(checkpoint.applicationHeight, word("f"), actionHash, checkpoint.blockHeight)
	if after.Balance != before.Balance-consensus.SignedActionFeeYNXT || after.Nonce != before.Nonce+1 ||
		!bytes.Equal(updated[2], initial[2]) || !bytes.Equal(updated[3], initial[3]) {
		t.Fatal("committed update did not charge one fee or preserve original deployment evidence")
	}

	stop()
	journal, err := os.ReadFile(options.state)
	if err != nil || len(journal) == 0 {
		t.Fatalf("read committed application journal: %v", err)
	}
	stopCold := startLoopbackCometProcess(t, ctx, binary, args, client)
	height, appHash := waitLoopbackCometInitialCommit(t, ctx, client, checkpoint.applicationHeight)
	restored, _ := read(height, word("f"), actionHash, checkpoint.blockHeight)
	if height != checkpoint.applicationHeight || !bytes.Equal(appHash, checkpoint.appHash) {
		t.Fatal("cold Comet changed the committed application checkpoint")
	}
	for i, raw := range updated {
		if !bytes.Equal(raw, restored[i]) {
			t.Fatalf("cold Comet changed %s at height %d", paths[i], height)
		}
	}
	stopCold()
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
}
