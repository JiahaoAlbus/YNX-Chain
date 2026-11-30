//go:build unix

package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	rpcclient "github.com/cometbft/cometbft/rpc/client"
	rpchttp "github.com/cometbft/cometbft/rpc/client/http"
	"github.com/decred/dcrd/dcrec/secp256k1/v4"
)

func TestBootstrapCometProcessMigratedPQQuorumContinuation(t *testing.T) {
	comet := buildLoopbackCometTestTool(t, "YNX_COMET_STARTUP_TEST_BINARY", "ynx-comet", ".")
	gateway := buildLoopbackCometTestTool(t, "YNX_BFT_GATEWAY_STARTUP_TEST_BINARY", "ynx-bft-gatewayd", "../ynx-bft-gatewayd")
	const evidenceEnv = "YNX_WALLET_PQ_CONTRACT_PUBLIC_EVIDENCE_DIR"
	expectedGatewayCommit := os.Getenv("YNX_WALLET_PQ_CONTRACT_EXPECTED_GATEWAY_COMMIT")
	if os.Getenv(evidenceEnv) != "" && expectedGatewayCommit == "" {
		t.Fatal("public quorum evidence requires the independently selected Gateway build commit")
	}
	gatewayBuild := migratedQuorumGatewayBuild(t, gateway, expectedGatewayCommit)
	const name = "SampleEVMWriteCounter"
	source, err := os.ReadFile(filepath.Join("..", "..", "contracts", "devtools", name+".sol"))
	if err != nil {
		t.Fatal(err)
	}
	var validators []chain.Validator
	for i := 1; i <= 4; i++ {
		id := fmt.Sprintf("ynx_validator_fixture_%d", i)
		validators = append(validators, chain.Validator{Address: id, Moniker: id, VotingPower: 1, Active: true})
	}
	devnet := chain.NewDevnetWithValidators(chain.DefaultNetworkConfig("testnet"), validators)
	classic, err := secp256k1.GeneratePrivateKey()
	if err != nil {
		t.Fatal(err)
	}
	defer classic.Zero()
	owner, err := consensus.NativeAddress(classic.PubKey().SerializeCompressed())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := devnet.Faucet(owner, 1000); err != nil {
		t.Fatal(err)
	}
	devnet.ProduceBlock()
	artifact, _, err := devnet.DeployContractWithArgs(owner, name, strings.TrimSpace(string(source)), []string{"7"})
	if err != nil {
		t.Fatal(err)
	}
	devnet.ProduceBlock()
	signer := registerMigratedContractPQOwner(t, devnet, owner, classic)
	migration, err := devnet.ExportConsensusMigrationState()
	if err != nil {
		t.Fatal(err)
	}
	originalCommitment, err := chain.ContractExecutionStateCommitment(migration.Runtime.Contracts[artifact.Address])
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	t.Chdir(root)
	bases, release := reserveMigratedQuorumPorts(t)
	manifest, err := consensus.GenerateEphemeralNetwork(migration, consensus.EphemeralNetworkOptions{
		RootDir: filepath.Join(root, "quorum"), BaseP2P: bases[0], BaseRPC: bases[1], BaseABCI: bases[2],
	})
	release()
	if err != nil {
		t.Fatal(err)
	}
	// Record expectations before starting a Gateway or reading any HTTP
	// observations. These values identify only this disposable fixture.
	writeWalletPublicEvidence(t, os.Getenv(evidenceEnv), "fixture-source.json", map[string]any{
		"version": "ynx-pq-quorum-fixture-source-v1", "fixtureOnly": true, "chainId": manifest.ChainID,
		"cometNodeId": manifest.Nodes[0].NodeID, "nativeGenesisHash": migration.OriginalGenesisHash,
		"cometGenesisSHA256": manifest.GenesisHash, "migrationStateHash": manifest.MigrationStateHash,
		"target": artifact.Address, "owner": owner, "gatewayBuild": gatewayBuild,
	})

	ctx, cancel := context.WithTimeout(context.Background(), 70*time.Second)
	t.Cleanup(cancel)
	clients := make([]*rpchttp.HTTP, len(manifest.Nodes))
	launches := make([][]string, len(manifest.Nodes))
	for i, node := range manifest.Nodes {
		config := filepath.Join(node.Home, "config", "config.toml")
		raw, err := os.ReadFile(config)
		if err != nil {
			t.Fatal(err)
		}
		const emptyBlocks = "\ncreate_empty_blocks = true\n"
		if bytes.Count(raw, []byte(emptyBlocks)) != 1 {
			t.Fatal("generated config is missing its empty-block setting")
		}
		raw = bytes.Replace(raw, []byte(emptyBlocks), []byte("\ncreate_empty_blocks = false\n"), 1)
		if err := os.WriteFile(config, raw, 0600); err != nil {
			t.Fatal(err)
		}
		clients[i], err = rpchttp.New(node.RPCURL, "/websocket")
		if err != nil {
			t.Fatal(err)
		}
		launches[i] = []string{"start", "--home", node.Home, "--migration-state", manifest.MigrationPath, "--abci-state", node.ABCIStatePath,
			"--abci-state-layout", "block-journal", "--consensus-genesis-sha256", manifest.GenesisHash,
			"--original-genesis-hash", migration.OriginalGenesisHash, "--bound-migration-state-hash", manifest.MigrationStateHash}
	}
	var stopObservedNode func()
	for i, client := range clients {
		stop := startLoopbackCometProcess(t, ctx, comet, launches[i], client)
		if i == 0 {
			stopObservedNode = stop
		}
	}
	openGateway := func() *loopbackWalletGateway {
		return startLoopbackWalletGateway(t, ctx, gateway, manifest.Nodes[0].RPCURL,
			"-migration-height", strconv.FormatUint(migration.Height, 10), "-migration-block-hash", migration.LastBlockHash,
			"-pq-observer-node-id", manifest.Nodes[0].NodeID, "-pq-observer-native-genesis", migration.OriginalGenesisHash,
			"-pq-observer-comet-genesis", manifest.GenesisHash, "-pq-observer-migration-state", manifest.MigrationStateHash)
	}
	proxy := openGateway()
	target := artifact.Address
	firstCommitted := int64(migration.Height) + 2
	sourceCheckpoint := migratedQuorumWalletCheckpoint{height: firstCommitted}
	read := func(stage string, at int64, appHash []byte, storage int) (consensus.PQContractExecutionState, chain.ConsensusAccount, []byte) {
		t.Helper()
		appHash = waitMigratedQuorumCheckpoint(t, ctx, manifest, clients, at, appHash)
		sourceCheckpoint.verify(t, ctx, proxy, clients[0], migration, gatewayBuild, at, appHash, evidenceEnv, stage)
		route := "/ide/contracts/" + target + "/pq-execution-state?height=" + strconv.FormatInt(at, 10)
		headers, raw := proxy.readBootstrap(t, ctx, route, http.StatusOK, 16<<10)
		var view struct {
			Source         string                             `json:"source"`
			GatewayBuild   buildinfo.Info                     `json:"gatewayBuild"`
			CometNodeID    string                             `json:"cometNodeId"`
			Identity       consensus.PQWalletIdentityView     `json:"identity"`
			ExecutionState consensus.PQContractExecutionState `json:"executionState"`
		}
		if err := json.Unmarshal(raw, &view); err != nil {
			t.Fatal(err)
		}
		if view.Source != "configured-comet-rpc" || view.GatewayBuild != gatewayBuild || view.CometNodeID != manifest.Nodes[0].NodeID ||
			view.Identity.NativeGenesisHash != migration.OriginalGenesisHash || view.Identity.CometGenesisSHA256 != manifest.GenesisHash ||
			view.Identity.MigrationStateHash != manifest.MigrationStateHash || view.Identity.CurrentStateHeight != at ||
			view.Identity.CurrentStateAppHash != hex.EncodeToString(appHash) || view.ExecutionState.Height != at ||
			view.ExecutionState.AppHash != view.Identity.CurrentStateAppHash || view.ExecutionState.Target != target {
			t.Fatalf("%s returned mismatched observation: %s", stage, raw)
		}
		const slot = "0x" + "0000000000000000000000000000000000000000000000000000000000000000"
		var accountRaw []byte
		for i, client := range clients {
			opts := rpcclient.ABCIQueryOptions{Height: at}
			state, err := client.ABCIQueryWithOptions(ctx, consensus.PQContractExecutionStatePath+target, nil, opts)
			if err != nil || state == nil || state.Response.Code != 0 || state.Response.Height != at || string(state.Response.Key) != target {
				t.Fatalf("%s: validator %d execution read: %+v %v", stage, i+1, state, err)
			}
			var actual consensus.PQContractExecutionState
			if err := json.Unmarshal(state.Response.Value, &actual); err != nil || actual != view.ExecutionState {
				t.Fatalf("%s: validator %d and Gateway returned different execution state: %v", stage, i+1, err)
			}
			contract, err := client.ABCIQueryWithOptions(ctx, "/ide/contracts/"+target, nil, opts)
			if err != nil || contract == nil || contract.Response.Code != 0 || contract.Response.Height != at {
				t.Fatalf("%s: validator %d original contract read: %+v %v", stage, i+1, contract, err)
			}
			var deployed consensus.BFTContract
			if err := json.Unmarshal(contract.Response.Value, &deployed); err != nil ||
				deployed.RuntimeStorage[slot] != fmt.Sprintf("0x%064x", storage) || deployed.SourceAnchor != manifest.MigrationStateHash ||
				deployed.DeployedBytecodeHash != artifact.DeployedBytecodeHash {
				t.Fatalf("%s: validator %d returned changed provenance or storage: %v", stage, i+1, err)
			}
			result, err := client.ABCIQueryWithOptions(ctx, "/accounts/"+owner, nil, opts)
			if err != nil || result == nil || result.Response.Code != 0 || result.Response.Height != at {
				t.Fatalf("%s: validator %d account read: %+v %v", stage, i+1, result, err)
			}
			if i == 0 {
				accountRaw = result.Response.Value
			} else if !bytes.Equal(accountRaw, result.Response.Value) {
				t.Fatalf("%s: validator %d returned different account bytes", stage, i+1)
			}
		}
		var account chain.ConsensusAccount
		if err := json.Unmarshal(accountRaw, &account); err != nil || account.Address != owner {
			t.Fatalf("%s: missing original account: %v", stage, err)
		}
		accountRoute := "/accounts/" + owner + "/authorization"
		authHeaders, authRaw := proxy.readBootstrap(t, ctx, accountRoute, http.StatusOK, consensus.MaxPQWalletQueryBytes)
		var auth consensus.PQWalletAccountView
		if err := json.Unmarshal(authRaw, &auth); err != nil {
			t.Fatalf("%s: decode Gateway account authorization: %v", stage, err)
		}
		if err := consensus.ValidatePQWalletAccountView(auth, owner); err != nil || auth.CommittedHeight != at ||
			auth.CommittedAppHash != view.Identity.CurrentStateAppHash || auth.NetworkID != migration.OriginalGenesisHash ||
			auth.LedgerNonce != account.Nonce || auth.AuthorizationStatus != "active" || !auth.PQSigningEnabled {
			t.Fatalf("%s: account authorization differs from the committed observation: %v", stage, err)
		}
		captureWalletPublicHTTP(t, evidenceEnv, stage, route, migration.OriginalGenesisHash, http.StatusOK, headers, raw)
		captureWalletPublicHTTP(t, evidenceEnv, stage+"-authorization", accountRoute, migration.OriginalGenesisHash, http.StatusOK, authHeaders, authRaw)
		t.Logf("%s four loopback validator reads at height=%d appHash=%x bodySHA256=%x", stage, at, appHash, sha256.Sum256(raw))
		return view.ExecutionState, account, raw
	}
	before, initialAccount, _ := read("initial", firstCommitted, nil, 7)
	if before.ExpectedStorageCommitment != originalCommitment {
		t.Fatal("Gateway did not observe the original migrated contract")
	}
	move := func(state consensus.PQContractExecutionState, account chain.ConsensusAccount, delta int) loopbackCometCheckpoint {
		t.Helper()
		wire := migratedContractPQUpdate(t, migration, owner, signer, state, fmt.Sprintf("0x7cf5dab0%064x", delta), account.Nonce+1)
		defer clear(wire)
		return commitLoopbackCometTx(t, ctx, clients[0], wire, state.Height+1)
	}
	first := move(before, initialAccount, 3)
	after, account, committed := read("committed", first.applicationHeight, first.appHash, 10)
	assertMigratedQuorumCall(t, before, initialAccount, after, account)

	proxy.stop()
	stopObservedNode()
	startLoopbackCometProcess(t, ctx, comet, launches[0], clients[0])
	proxy = openGateway()
	cold, coldAccount, restarted := read("cold", first.applicationHeight, first.appHash, 10)
	if !bytes.Equal(committed, restarted) || cold != after || coldAccount.Nonce != account.Nonce || coldAccount.Balance != account.Balance {
		t.Fatal("reopened Gateway or Comet changed the committed observation")
	}
	second := move(cold, coldAccount, 1)
	continued, nextAccount, _ := read("continued", second.applicationHeight, second.appHash, 11)
	assertMigratedQuorumCall(t, cold, coldAccount, continued, nextAccount)
}

func migratedQuorumGatewayBuild(t *testing.T, binary, expectedCommit string) buildinfo.Info {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, binary, "--build-info")
	cmd.Env = []string{}
	raw, err := cmd.Output()
	if err != nil {
		t.Fatalf("read Gateway build identity: %v", err)
	}
	var info buildinfo.Info
	if err := json.Unmarshal(raw, &info); err != nil || buildinfo.Normalize(info) != info {
		t.Fatalf("invalid Gateway build identity: %q, %v", raw, err)
	}
	if expectedCommit != "" {
		commit, err := hex.DecodeString(expectedCommit)
		_, invalidTime := time.Parse(time.RFC3339, info.BuildTime)
		if err != nil || len(commit) != 20 || hex.EncodeToString(commit) != expectedCommit ||
			info.Commit != expectedCommit || info.Release == "local" || invalidTime != nil {
			t.Fatalf("Gateway build identity differs from selected fixture source %s: %s", expectedCommit, raw)
		}
	}
	return info
}

type migratedQuorumWalletCheckpoint struct {
	height int64
	hash   string
}

func (anchor *migratedQuorumWalletCheckpoint) verify(t *testing.T, ctx context.Context, gateway *loopbackWalletGateway, client *rpchttp.HTTP, migration chain.ConsensusMigrationState, build buildinfo.Info, at int64, appHash []byte, evidenceEnv, stage string) {
	t.Helper()
	const genesisRoute = "/blocks/0"
	genesisHeaders, genesisRaw := gateway.readJSONHTTP(t, ctx, genesisRoute, http.StatusOK, 32<<10, false)
	var genesis struct {
		Height              *uint64 `json:"height"`
		Hash                string  `json:"hash"`
		Source              string  `json:"source"`
		IndependentFinality *bool   `json:"independentFinality"`
	}
	if err := json.Unmarshal(genesisRaw, &genesis); err != nil || genesis.Height == nil || *genesis.Height != 0 ||
		genesis.Hash != migration.OriginalGenesisHash || genesis.Source != "source_import" ||
		genesis.IndependentFinality == nil || *genesis.IndependentFinality {
		t.Fatalf("%s: Gateway source genesis is not the original native anchor: %v", stage, err)
	}

	const statusRoute = "/status"
	statusHeaders, statusRaw := gateway.readBootstrap(t, ctx, statusRoute, http.StatusOK, 32<<10)
	var status struct {
		ChainID                int64                                `json:"chainId"`
		Height                 int64                                `json:"height"`
		CometChainID           string                               `json:"cometChainId"`
		LatestBlockHash        string                               `json:"latestBlockHash"`
		Build                  buildinfo.Info                       `json:"build"`
		ValidatorCount         int                                  `json:"validatorCount"`
		CatchingUp             *bool                                `json:"catchingUp"`
		Persistence            *bool                                `json:"persistence"`
		PersistenceError       *string                              `json:"persistenceError"`
		PersistenceObservation consensus.ApplicationPersistenceView `json:"persistenceObservation"`
		MigrationHeight        uint64                               `json:"migrationHeight"`
		MigrationBlockHash     string                               `json:"migrationBlockHash"`
		PublicCutoverReady     bool                                 `json:"publicCutoverReady"`
	}
	if err := json.Unmarshal(statusRaw, &status); err != nil || status.Build != build ||
		status.ChainID != migration.Network.ChainID || status.CometChainID != "ynx_6423-1" || status.Height != at ||
		status.ValidatorCount != 4 || status.CatchingUp == nil || *status.CatchingUp ||
		status.Persistence == nil || !*status.Persistence || status.PersistenceError == nil || *status.PersistenceError != "" ||
		status.PersistenceObservation.StateHeight != at || status.PersistenceObservation.StateAppHash != hex.EncodeToString(appHash) ||
		status.MigrationHeight != migration.Height || status.MigrationBlockHash != migration.LastBlockHash || status.PublicCutoverReady {
		t.Fatalf("%s: Gateway health differs from the selected committed snapshot: %v, %s", stage, err, statusRaw)
	}

	block, err := client.Block(ctx, &at)
	if err != nil || block == nil || block.Block == nil || block.Block.Height != at || len(block.BlockID.Hash) != sha256.Size {
		t.Fatalf("%s: local Comet status block could not be read: %v", stage, err)
	}
	if status.LatestBlockHash != hex.EncodeToString(block.BlockID.Hash) {
		t.Fatalf("%s: Gateway status hash does not match the local committed block", stage)
	}
	if anchor.hash == "" {
		if at != anchor.height {
			t.Fatal("first Wallet source checkpoint was not selected independently of the Gateway")
		}
		anchor.hash = hex.EncodeToString(block.BlockID.Hash)
	}
	checkpointRoute := "/blocks/" + strconv.FormatInt(anchor.height, 10)
	checkpointHeaders, checkpointRaw := gateway.readJSONHTTP(t, ctx, checkpointRoute, http.StatusOK, 32<<10, false)
	var checkpoint struct {
		Height int64  `json:"height"`
		Hash   string `json:"hash"`
	}
	if err := json.Unmarshal(checkpointRaw, &checkpoint); err != nil ||
		checkpoint.Height != anchor.height || checkpoint.Hash != anchor.hash {
		t.Fatalf("%s: Gateway checkpoint does not match the selected original Comet block: %v", stage, err)
	}
	captureWalletPublicHTTP(t, evidenceEnv, stage+"-genesis", genesisRoute, migration.OriginalGenesisHash, http.StatusOK, genesisHeaders, genesisRaw)
	captureWalletPublicHTTP(t, evidenceEnv, stage+"-status", statusRoute, migration.OriginalGenesisHash, http.StatusOK, statusHeaders, statusRaw)
	captureWalletPublicHTTP(t, evidenceEnv, stage+"-checkpoint", checkpointRoute, migration.OriginalGenesisHash, http.StatusOK, checkpointHeaders, checkpointRaw)
	t.Logf("%s Wallet source anchor height=%d blockHash=%s nativeGenesis=%s", stage, anchor.height, anchor.hash, migration.OriginalGenesisHash)
}

func assertMigratedQuorumCall(t *testing.T, previous consensus.PQContractExecutionState, before chain.ConsensusAccount, current consensus.PQContractExecutionState, after chain.ConsensusAccount) {
	t.Helper()
	if current.ExpectedStorageCommitment == previous.ExpectedStorageCommitment || current.Height <= previous.Height ||
		after.Nonce != before.Nonce+1 || after.Balance != before.Balance-int64(ynxauth.ContractExecuteFee) {
		t.Fatal("expected one committed storage change, fee and nonce")
	}
}

func waitMigratedQuorumCheckpoint(t *testing.T, ctx context.Context, manifest consensus.EphemeralNetworkManifest, clients []*rpchttp.HTTP, height int64, appHash []byte) []byte {
	t.Helper()
	var reason string
	for ctx.Err() == nil {
		observed := appHash
		ready := true
		for i, client := range clients {
			status, err := client.Status(ctx)
			if err != nil || status == nil || string(status.NodeInfo.ID()) != manifest.Nodes[i].NodeID || status.SyncInfo.CatchingUp || status.SyncInfo.LatestBlockHeight != height {
				reason = fmt.Sprintf("validator %d has not exposed synchronized height %d: status=%+v error=%v", i+1, height, status, err)
				ready = false
				break
			}
			info, err := client.ABCIInfo(ctx)
			if err != nil || info == nil || info.Response.LastBlockHeight != height || len(info.Response.LastBlockAppHash) != sha256.Size {
				reason = fmt.Sprintf("validator %d has not committed application height %d: %v", i+1, height, err)
				ready = false
				break
			}
			if observed == nil {
				observed = bytes.Clone(info.Response.LastBlockAppHash)
			} else if !bytes.Equal(observed, info.Response.LastBlockAppHash) {
				t.Fatalf("validator %d committed a different app hash at height %d", i+1, height)
			}
		}
		if ready {
			return observed
		}
		select {
		case <-ctx.Done():
		case <-time.After(40 * time.Millisecond):
		}
	}
	t.Fatalf("quorum checkpoint unavailable: %s", reason)
	return nil
}

func reserveMigratedQuorumPorts(t *testing.T) ([3]int, func()) {
	t.Helper()
	var bases [3]int
	var reserved []net.Listener
	release := func() {
		for _, port := range reserved {
			_ = port.Close()
		}
		reserved = nil
	}
	t.Cleanup(release)
	for group := range bases {
		for attempt := 0; attempt < 40; attempt++ {
			first, err := net.Listen("tcp4", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			base := first.Addr().(*net.TCPAddr).Port
			ports := []net.Listener{first}
			for offset := 1; offset <= 3 && base+offset <= 65535; offset++ {
				port, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", base+offset))
				if err != nil {
					break
				}
				ports = append(ports, port)
			}
			if len(ports) == 4 {
				bases[group] = base
				reserved = append(reserved, ports...)
				break
			}
			for _, port := range ports {
				_ = port.Close()
			}
		}
		if bases[group] == 0 {
			t.Fatal("could not allocate disposable loopback ports for quorum")
		}
	}
	return bases, release
}
