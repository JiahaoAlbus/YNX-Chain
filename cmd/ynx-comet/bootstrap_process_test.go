//go:build unix

package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
	cmtconfig "github.com/cometbft/cometbft/config"
	rpcclient "github.com/cometbft/cometbft/rpc/client"
	rpchttp "github.com/cometbft/cometbft/rpc/client/http"
	"github.com/decred/dcrd/dcrec/secp256k1/v4"
	"github.com/decred/dcrd/dcrec/secp256k1/v4/ecdsa"
)

func startLoopbackCometProcess(t *testing.T, ctx context.Context, binary string, args []string, rpc *rpchttp.HTTP) func() {
	t.Helper()
	return startLoopbackTestProcess(t, ctx, binary, args, syscall.SIGTERM, func(probe context.Context) error {
		_, err := rpc.Status(probe)
		return err
	})
}

func startLoopbackTestProcess(t *testing.T, ctx context.Context, binary string, args []string, signal os.Signal, ready func(context.Context) error) func() {
	t.Helper()
	name := filepath.Base(binary)
	logFile, err := os.CreateTemp(t.TempDir(), name+"-*.log")
	if err != nil {
		t.Fatal(err)
	}
	command := exec.CommandContext(ctx, binary, args...)
	command.Env = []string{} // Only the explicit test home and config apply.
	command.Stdout, command.Stderr = logFile, logFile
	err = command.Start()
	_ = logFile.Close()
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	var exitErr error
	go func() {
		exitErr = command.Wait()
		close(done)
	}()
	readLog := func() []byte {
		raw, _ := os.ReadFile(logFile.Name())
		return raw
	}
	var once sync.Once
	stop := func() {
		t.Helper()
		once.Do(func() {
			if err := command.Process.Signal(signal); err != nil && !errors.Is(err, os.ErrProcessDone) {
				t.Errorf("stop %s: %v", name, err)
				_ = command.Process.Kill()
			}
			<-done
			if exitErr != nil {
				t.Errorf("%s exit: %v\n%s", name, exitErr, readLog())
			} else {
				t.Logf("normal %s pid=%d exited cleanly", name, command.Process.Pid)
			}
		})
	}
	t.Cleanup(stop)
	for {
		probe, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
		err := ready(probe)
		cancel()
		if err == nil {
			return stop
		}
		select {
		case <-done:
			t.Fatalf("%s exited during normal startup: %v\n%s", name, exitErr, readLog())
		case <-ctx.Done():
			t.Fatalf("%s did not open loopback RPC: %v\n%s", name, err, readLog())
		case <-time.After(30 * time.Millisecond):
		}
	}
}

func TestCometStartRejectsPositionalsBeforeConfig(t *testing.T) {
	binary := buildLoopbackCometTestTool(t, "YNX_COMET_STARTUP_TEST_BINARY", "ynx-comet", ".")
	for _, name := range []string{"start", "node", "run"} {
		t.Run(name, func(t *testing.T) {
			home := filepath.Join(t.TempDir(), "unused-home")
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, binary, name, "--home", home, "--log_level", "invalid-fixture-log-level", "--", "unexpected")
			cmd.Env = []string{}
			var stderr bytes.Buffer
			cmd.Stderr = &stderr
			raw, err := cmd.Output()
			var exit *exec.ExitError
			if !errors.As(err, &exit) || exit.ExitCode() != 1 || len(raw) != 0 ||
				!strings.Contains(stderr.String(), `unknown command "unexpected"`) {
				t.Fatalf("expected usage refusal before config, got %q, %q, %v", raw, stderr.String(), err)
			}
			if _, err := os.Lstat(home); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("argument refusal touched the supplied home: %v", err)
			}
		})
	}
}

func TestBootstrapCometProcessCommitsAndColdRestarts(t *testing.T) {
	binary := buildLoopbackCometTestTool(t, "YNX_COMET_STARTUP_TEST_BINARY", "ynx-comet", ".")
	t.Run("native", func(t *testing.T) { testBootstrapCometProcess(t, binary, "") })
	t.Run("account-pq-whole", func(t *testing.T) {
		txTool := buildLoopbackCometTestTool(t, "YNX_CONSENSUS_TX_STARTUP_TEST_BINARY", "ynx-consensus-tx", "../ynx-consensus-tx")
		testBootstrapCometProcess(t, binary, txTool)
	})
}

func TestBootstrapCometProcessReadBoundAbsentWholeOwner(t *testing.T) {
	binary := buildLoopbackCometTestTool(t, "YNX_COMET_STARTUP_TEST_BINARY", "ynx-comet", ".")
	txTool := buildLoopbackCometTestTool(t, "YNX_CONSENSUS_TX_STARTUP_TEST_BINARY", "ynx-consensus-tx", "../ynx-consensus-tx")
	gatewayTool := buildLoopbackCometTestTool(t, "YNX_BFT_GATEWAY_STARTUP_TEST_BINARY", "ynx-bft-gatewayd", "../ynx-bft-gatewayd")
	f := newCometJournalFixtureWithAccountPQ(t, true)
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
	rpcURL := strings.Replace(config.RPC.ListenAddress, "tcp://", "http://", 1)
	client, err := rpchttp.New(rpcURL, "/websocket")
	if err != nil {
		t.Fatal(err)
	}

	destination, err := url.Parse(rpcURL)
	if err != nil {
		t.Fatal(err)
	}
	const routedPath = "/comet/rpc"
	const routeSelector = "network=local&label=fixture%2Fread&label=committed+state"
	reverseProxy := httputil.NewSingleHostReverseProxy(destination)
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost || r.URL.Path != routedPath || r.URL.RawQuery != routeSelector {
			t.Logf("configured RPC selector missing: path=%q query=%q", r.URL.Path, r.URL.RawQuery)
			http.Error(w, "configured RPC selector missing", http.StatusNotFound)
			return
		}
		r.URL.Path, r.URL.RawPath, r.URL.RawQuery = "/", "", ""
		reverseProxy.ServeHTTP(w, r)
	}))
	defer proxy.Close()
	routedRPC := proxy.URL + routedPath + "?" + routeSelector

	// The original fixture's recipient remains unfunded because this test
	// only reads the signed local intent and never submits it.
	network, err := hex.DecodeString(f.migration.OriginalGenesisHash)
	if err != nil {
		t.Fatal(err)
	}
	message, err := (ynxauth.Transfer{ChainID: network, NativeChainID: uint64(f.migration.Network.ChainID),
		From: f.recipient, To: f.owner, Amount: 1, Fee: 1, Nonce: 1}).SigningBytes()
	if err != nil {
		t.Fatal(err)
	}
	key, _, err := ynxbatch.KeyGen()
	if err != nil {
		t.Fatal(err)
	}
	defer key.Destroy()
	batch, err := ynxbatch.BatchSign(key, ynxbatch.Metadata{ChainID: network, Owner: f.recipient, Purpose: ynxauth.TransactionPurpose},
		[][]byte{message}, ynxbatch.SignOptions{Optimized: true})
	if err != nil {
		t.Fatal(err)
	}
	defer batch.Discard()
	wire, err := batch.WholeWire()
	if err != nil {
		t.Fatal(err)
	}
	payload, err := consensus.EncodePQTransaction(consensus.PQWholeType, wire)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "absent-owner.wire")
	if err := os.WriteFile(path, wire, 0600); err != nil {
		t.Fatal(err)
	}

	args := []string{"start", "--home", config.RootDir, "--migration-state", options.migration,
		"--abci-state", options.state, "--abci-state-layout", layout,
		"--consensus-genesis-sha256", options.genesisHash, "--original-genesis-hash", options.originalGenesisHash,
		"--bound-migration-state-hash", options.migrationHash}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	t.Cleanup(cancel)
	stop := startLoopbackCometProcess(t, ctx, binary, args, client)
	height, initialAppHash := waitLoopbackCometInitialCommit(t, ctx, client, f.doc.InitialHeight)
	appHash := hex.EncodeToString(initialAppHash)

	read := func(endpoint, status string) []byte {
		t.Helper()
		read := exec.CommandContext(ctx, txTool, "read-pq-whole-account", "-wire", path, "-rpc", endpoint)
		var diagnostics bytes.Buffer
		read.Stderr = &diagnostics
		raw, err := read.Output()
		var exit *exec.ExitError
		if !errors.As(err, &exit) || exit.ExitCode() != 1 {
			t.Fatalf("unexpected account observation exit for %s: %v %s", status, err, diagnostics.String())
		}
		var view struct {
			Schema, Status, Owner, BatchHash, ABCITransactionHash string
			Account                                               json.RawMessage
			Absence                                               *struct {
				Height  int64 `json:"height,string"`
				AppHash string
			}
		}
		if err := json.Unmarshal(raw, &view); err != nil || view.Status != status ||
			view.Schema != "ynx-consensus-pq-whole-account/v1" || view.Owner != f.recipient ||
			view.BatchHash != consensus.SignedTransactionHash(wire) || view.ABCITransactionHash != consensus.SignedTransactionHash(payload) ||
			len(view.Account) != 0 {
			t.Fatalf("unexpected account result: %s %v", raw, err)
		}
		if status == "absent" {
			if view.Absence == nil || view.Absence.Height != height || view.Absence.AppHash != appHash {
				t.Fatalf("absence lost the real application checkpoint: %s", raw)
			}
		} else if view.Absence != nil {
			t.Fatalf("offline read reported an account checkpoint: %s", raw)
		}
		t.Logf("read-pq-whole-account %s: %s", status, bytes.TrimSpace(raw))
		return raw
	}
	originalGenesis, err := os.ReadFile(config.GenesisFile())
	if err != nil {
		t.Fatal(err)
	}
	pins := consensus.ConsensusBootstrapPins{
		OriginalGenesisHash: options.originalGenesisHash, CometGenesisSHA256: options.genesisHash,
		MigrationStateHash: options.migrationHash,
	}
	gateway := startLoopbackWalletGateway(t, ctx, gatewayTool, rpcURL)
	metadata := gateway.checkNativeBootstrap(t, ctx, originalGenesis, f.migration.Network.ChainID, pins, height, appHash)
	authorizationPath := "/accounts/" + f.owner + "/authorization"
	readAuthorization := func(stage string) []byte {
		t.Helper()
		headers, raw := gateway.readBootstrap(t, ctx, authorizationPath, http.StatusOK, consensus.MaxPQWalletQueryBytes)
		var policy consensus.PQWalletAccountView
		if err := json.Unmarshal(raw, &policy); err != nil || consensus.ValidatePQWalletAccountView(policy, f.owner) != nil ||
			policy.NetworkID != pins.OriginalGenesisHash || policy.NativeChainID != f.migration.Network.ChainID ||
			policy.CommittedHeight != height || policy.CommittedAppHash != appHash ||
			!policy.Enabled || policy.Policy == nil || len(policy.Policy.Records) != 0 || len(policy.Policy.Revocations) != 0 ||
			policy.LedgerNonce != 0 || policy.CommittedPQSigningEnabled || policy.PQSigningEnabled ||
			policy.AuthorizationStatus != "legacy" || policy.CommittedAuthorizationStatus != "legacy" {
			t.Fatalf("unexpected unregistered owner observation from the running Gateway: %s (%v)", raw, err)
		}
		captureWalletAuthorizationHTTP(t, stage, authorizationPath, pins.OriginalGenesisHash, http.StatusOK, headers, raw)
		t.Logf("Gateway Wallet owner observation: height=%d committedAppHash=%s records=%d signingEnabled=%t",
			policy.CommittedHeight, policy.CommittedAppHash, len(policy.Policy.Records), policy.PQSigningEnabled)
		return raw
	}
	authorization := readAuthorization("wallet-authorization-legacy")
	before := read(rpcURL, "absent")
	if !bytes.Equal(read(routedRPC, "absent"), before) {
		t.Fatal("configured RPC route changed the original Whole account absence")
	}
	stop()
	gateway.checkUnavailableNativeBootstrap(t, ctx)
	gateway.checkUnavailableAuthorization(t, ctx, f.owner, pins.OriginalGenesisHash, "wallet-authorization-legacy-unavailable")
	read(routedRPC, "unknown")
	stopCold := startLoopbackCometProcess(t, ctx, binary, args, client)
	if !bytes.Equal(read(routedRPC, "absent"), before) {
		t.Fatal("cold restart changed original Whole account absence")
	}
	after := gateway.checkNativeBootstrap(t, ctx, originalGenesis, f.migration.Network.ChainID, pins, height, appHash)
	if !bytes.Equal(metadata, after) {
		t.Fatal("cold restart changed the native transfer metadata")
	}
	if !bytes.Equal(authorization, readAuthorization("wallet-authorization-legacy-cold-restart")) {
		t.Fatal("cold restart changed the Wallet owner observation")
	}
	stopCold()
	currentGenesis, err := os.ReadFile(config.GenesisFile())
	if err != nil || !bytes.Equal(originalGenesis, currentGenesis) {
		t.Fatalf("readonly flow changed the original Genesis file: %v", err)
	}
	saved, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(saved, wire) {
		t.Fatalf("read-only observation changed the original signed Whole: %v", err)
	}
}

func buildLoopbackCometTestTool(t *testing.T, env, name, target string) string {
	t.Helper()
	binary := os.Getenv(env)
	if binary == "" {
		binary = filepath.Join(t.TempDir(), name)
		ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		defer cancel()
		build := exec.CommandContext(ctx, "go", "build", "-mod=readonly", "-p", "1", "-o", binary, target)
		if raw, err := build.CombinedOutput(); err != nil {
			t.Fatalf("build normal %s: %v\n%s", name, err, raw)
		}
	}
	return binary
}

func testBootstrapCometProcess(t *testing.T, binary, txTool string) {
	t.Helper()
	accountPQ := txTool != ""
	var gatewayBinary string
	if accountPQ {
		gatewayBinary = buildLoopbackCometTestTool(t, "YNX_BFT_GATEWAY_STARTUP_TEST_BINARY", "ynx-bft-gatewayd", "../ynx-bft-gatewayd")
	}
	f := newCometJournalFixtureWithAccountPQ(t, accountPQ)
	if len(f.doc.Validators) != 1 {
		t.Fatal("expected one isolated test validator")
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
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	t.Cleanup(cancel)
	stop := startLoopbackCometProcess(t, ctx, binary, args, client)
	payload, firstHeight := f.transfer, f.doc.InitialHeight
	wantNonce, wantBalance := uint64(1), int64(992)
	var wholeWire []byte
	var wholeWirePath string
	rpcURL := strings.Replace(config.RPC.ListenAddress, "tcp://", "http://", 1)
	var walletGateway *loopbackWalletGateway
	var readAuthorization func(*testing.T, loopbackCometCheckpoint, uint64, string) []byte
	readWholeAccount := func(status string, height int64, appHash []byte, nonce uint64, balance int64) []byte {
		t.Helper()
		read := exec.CommandContext(ctx, txTool, "read-pq-whole-account", "-wire", wholeWirePath, "-rpc", rpcURL)
		var diagnostics bytes.Buffer
		read.Stderr = &diagnostics
		raw, err := read.Output()
		if (err == nil) != (status == "observed") {
			t.Fatalf("unexpected read-only CLI exit for %s: %v\n%s", status, err, diagnostics.String())
		}
		var view struct {
			Schema, Status, Owner, BatchHash, ABCITransactionHash string
			Account                                               *struct {
				Height  int64 `json:"height,string"`
				AppHash string
				Balance int64  `json:"balance,string"`
				Nonce   uint64 `json:"nonce,string"`
			}
		}
		if err := json.Unmarshal(raw, &view); err != nil || view.Status != status ||
			view.Schema != "ynx-consensus-pq-whole-account/v1" || view.Owner != f.owner || view.BatchHash != consensus.SignedTransactionHash(wholeWire) ||
			view.ABCITransactionHash != consensus.SignedTransactionHash(payload) {
			t.Fatalf("read-only CLI changed Whole identity or status: %v", err)
		}
		if status == "observed" {
			if view.Account == nil || view.Account.Height != height || view.Account.AppHash != hex.EncodeToString(appHash) ||
				view.Account.Nonce != nonce || view.Account.Balance != balance {
				t.Fatalf("read-only CLI returned the wrong committed account snapshot: %+v", view.Account)
			}
		} else if view.Account != nil {
			t.Fatal("unknown account observation carried state")
		}
		return raw
	}
	if accountPQ {
		initialHeight, _ := waitLoopbackCometInitialCommit(t, ctx, client, firstHeight)
		// Start PQ signing after the registration's proof block so the Wallet
		// read can distinguish committed from next-execution policy.
		registration, wire, intent := loopbackCometPQAccountWires(t, f, uint64(initialHeight+3))
		registered := commitLoopbackCometTx(t, ctx, client, registration, initialHeight+1)
		if uint64(registered.applicationHeight+1) != intent.ActivateAt {
			t.Fatalf("expected the registration checkpoint just before activation at %d, got %d", intent.ActivateAt, registered.applicationHeight)
		}
		t.Logf("account PQ registration height=%d", registered.blockHeight)
		walletGateway = startLoopbackWalletGateway(t, ctx, gatewayBinary, rpcURL)
		readAuthorization = func(t *testing.T, at loopbackCometCheckpoint, nonce uint64, committedStatus string) []byte {
			t.Helper()
			return walletGateway.checkRegisteredAuthorization(t, ctx, client, f.migration.Network.ChainID, at, uint64(registered.blockHeight), intent, nonce, committedStatus)
		}
		if !t.Run("wallet-authorization-after-registration", func(t *testing.T) {
			readAuthorization(t, registered, 1, "pending_activation")
		}) {
			t.FailNow()
		}
		wholeWirePath = filepath.Join(t.TempDir(), "signed-whole.wire")
		if err := os.WriteFile(wholeWirePath, wire, 0600); err != nil {
			t.Fatal(err)
		}
		wrap := exec.CommandContext(ctx, txTool, "wrap-pq-whole", "-wire", wholeWirePath)
		var diagnostics bytes.Buffer
		wrap.Stderr = &diagnostics
		payload, err = wrap.Output()
		if err != nil {
			t.Fatalf("wrap original Whole with normal offline CLI: %v\n%s", err, diagnostics.String())
		}
		envelope, wrappedWire, err := consensus.DecodePQTransaction(payload)
		if err != nil || envelope.Type != consensus.PQWholeType || !bytes.Equal(wrappedWire, wire) {
			t.Fatalf("offline CLI changed the original Whole: %v", err)
		}
		t.Logf("offline Whole envelope batch=%s abci=%s", consensus.SignedTransactionHash(wire), consensus.SignedTransactionHash(payload))
		wholeWire, firstHeight = wire, registered.blockHeight+1
		wantNonce, wantBalance = 2, 991
		readWholeAccount("observed", registered.applicationHeight, registered.appHash, 1, 999)
	}

	var checkpoint loopbackCometCheckpoint
	var attemptDirectory string
	var savedCheckTx []byte
	if accountPQ {
		attemptDirectory = t.TempDir()
		submit := exec.CommandContext(ctx, txTool, "submit-pq-whole", "-wire", wholeWirePath, "-rpc", rpcURL, "-attempt-dir", attemptDirectory)
		var diagnostics bytes.Buffer
		submit.Stderr = &diagnostics
		savedCheckTx, err = submit.Output()
		if err != nil {
			t.Fatalf("single CLI submission failed: %v\n%s", err, diagnostics.String())
		}
		var attempt struct {
			Status, BatchHash, ABCITransactionHash string
			CheckTxCode                            *uint32
		}
		if err := json.Unmarshal(savedCheckTx, &attempt); err != nil || attempt.Status != "checktx_accepted" ||
			attempt.BatchHash != consensus.SignedTransactionHash(wholeWire) || attempt.ABCITransactionHash != consensus.SignedTransactionHash(payload) ||
			attempt.CheckTxCode == nil || *attempt.CheckTxCode != 0 {
			t.Fatalf("submission CLI did not retain the original CheckTx result: %+v %v", attempt, err)
		}
		checkpoint = waitLoopbackCometTx(t, ctx, client, payload, firstHeight)
	} else {
		checkpoint = commitLoopbackCometTx(t, ctx, client, payload, firstHeight)
	}
	readAccount := func(address string, nonce uint64, balance int64) []byte {
		t.Helper()
		raw := queryLoopbackComet(t, ctx, client, "/accounts/"+address)
		var account chain.Account
		if err := json.Unmarshal(raw, &account); err != nil || account.Nonce != nonce || account.Balance != balance {
			t.Fatalf("unexpected local account nonce=%d balance=%d: %v", account.Nonce, account.Balance, err)
		}
		return raw
	}
	ownerBytes := readAccount(f.owner, wantNonce, wantBalance)
	recipientBytes := readAccount(f.recipient, 0, 7)
	var proofBytes, wholeAccountBytes []byte
	var absentAccountBytes []byte
	var walletAuthorization []byte
	var walletFeeModel json.RawMessage
	walletPins := consensus.ConsensusBootstrapPins{
		OriginalGenesisHash: options.originalGenesisHash, CometGenesisSHA256: options.genesisHash,
		MigrationStateHash: options.migrationHash,
	}
	readBoundAbsence := func() []byte {
		t.Helper()
		const owner = "0xffffffffffffffffffffffffffffffffffffffff"
		got, err := client.ABCIQueryWithOptions(ctx, consensus.PQWalletNativeAccountPath+owner, nil,
			rpcclient.ABCIQueryOptions{Height: checkpoint.applicationHeight})
		if err != nil || got.Response.Code != consensus.PQWalletNativeAccountAbsentCode || got.Response.Log != consensus.PQWalletNativeAccountAbsentLog {
			t.Fatalf("unexpected bound account absence status: %+v %v", got, err)
		}
		var view consensus.PQWalletNativeAccountView
		if err := json.Unmarshal(got.Response.Value, &view); err != nil || !view.Absent ||
			string(got.Response.Key) != owner || view.Owner != owner || view.Balance != nil || view.Nonce != nil ||
			got.Response.Height != checkpoint.applicationHeight ||
			consensus.ValidatePQWalletIdentityView(view.Identity, got.Response.Height) != nil ||
			view.Identity.NativeGenesisHash != walletPins.OriginalGenesisHash ||
			view.Identity.CometGenesisSHA256 != walletPins.CometGenesisSHA256 ||
			view.Identity.MigrationStateHash != walletPins.MigrationStateHash ||
			view.Identity.CurrentStateAppHash != hex.EncodeToString(checkpoint.appHash) {
			t.Fatalf("account absence lacked the committed identity: %s (%v)", got.Response.Value, err)
		}
		return got.Response.Value
	}
	if accountPQ {
		wholeAccountBytes = readWholeAccount("observed", checkpoint.applicationHeight, checkpoint.appHash, wantNonce, wantBalance)
		old, err := client.ABCIQueryWithOptions(ctx, consensus.PQWalletNativeAccountPath+f.owner, nil,
			rpcclient.ABCIQueryOptions{Height: checkpoint.applicationHeight - 1})
		if err != nil || old.Response.Code == 0 || len(old.Response.Value) != 0 {
			t.Fatalf("native account query accepted a stale height: %+v %v", old, err)
		}
		const absentAccount = "0xffffffffffffffffffffffffffffffffffffffff"
		absent, err := client.ABCIQueryWithOptions(ctx, "/accounts/"+absentAccount, nil,
			rpcclient.ABCIQueryOptions{Height: checkpoint.applicationHeight})
		if err != nil || absent.Response.Height != checkpoint.applicationHeight ||
			absent.Response.Code != 1 || absent.Response.Log != "YNX account not found" || len(absent.Response.Value) != 0 {
			t.Fatalf("unexpected committed account absence response: %+v %v", absent, err)
		}
		t.Logf("normal Comet returned account absence code=1 at committed height=%d", absent.Response.Height)
		absentAccountBytes = readBoundAbsence()
		proofBytes = readLoopbackCometWhole(t, ctx, client, wholeWire, payload, checkpoint.blockHeight)
		t.Run("wallet-authorization-after-whole", func(t *testing.T) {
			walletAuthorization = readAuthorization(t, checkpoint, wantNonce, "active")
		})
		walletFeeModel = walletGateway.checkAccountReads(t, ctx, f.owner, walletPins, checkpoint)
		walletGateway.checkUnavailablePersistence(t, ctx, options.state, checkpoint)
	}
	stop()
	if accountPQ {
		t.Run("wallet-authorization-unavailable", func(t *testing.T) {
			walletGateway.checkUnavailableAuthorization(t, ctx, f.owner, walletPins.OriginalGenesisHash, "wallet-authorization-unavailable")
		})
		offline := walletGateway.read(t, ctx, "ynx_getFeeModel")
		if len(offline.Result) != 0 || offline.Error == nil || offline.Error.Code != -32004 {
			t.Fatalf("Wallet fee model survived stopped Comet: %s %+v", offline.Result, offline.Error)
		}
		readWholeAccount("unknown", 0, nil, 0, 0)
		recover := exec.CommandContext(ctx, txTool, "read-pq-whole-attempt", "-wire", wholeWirePath, "-attempt-dir", attemptDirectory)
		recovered, err := recover.Output()
		if err != nil || !bytes.Equal(savedCheckTx, recovered) {
			t.Fatalf("offline CLI recovery changed the original CheckTx observation: %v", err)
		}
		t.Logf("Whole submission CLI retained CheckTx acceptance, recovered original attempt while node stopped")
	}
	committed, err := os.ReadFile(options.state)
	if err != nil || len(committed) == 0 {
		t.Fatalf("read committed block journal: %v", err)
	}
	stopCold := startLoopbackCometProcess(t, ctx, binary, args, client)
	cold, err := client.ABCIInfo(ctx)
	if err != nil || cold.Response.LastBlockHeight != checkpoint.applicationHeight || !bytes.Equal(cold.Response.LastBlockAppHash, checkpoint.appHash) {
		t.Fatalf("cold process changed application height or AppHash: %+v %v", cold, err)
	}
	if !bytes.Equal(ownerBytes, readAccount(f.owner, wantNonce, wantBalance)) ||
		!bytes.Equal(recipientBytes, readAccount(f.recipient, 0, 7)) {
		t.Fatal("cold process changed the original account readback")
	}
	if accountPQ {
		t.Run("wallet-authorization-cold-restart", func(t *testing.T) {
			if !bytes.Equal(walletAuthorization, readAuthorization(t, checkpoint, wantNonce, "active")) {
				t.Fatal("cold Comet changed the registered Wallet authorization response")
			}
		})
		if !bytes.Equal(absentAccountBytes, readBoundAbsence()) {
			t.Fatal("cold Comet changed the bound account absence observation")
		}
		t.Log("normal Comet retained identity-bound account absence after cold restart")
		if !bytes.Equal(walletFeeModel, walletGateway.checkAccountReads(t, ctx, f.owner, walletPins, checkpoint)) {
			t.Fatal("cold Comet changed the Wallet fee model")
		}
		t.Log("normal Wallet Gateway fee model and application persistence recovered after cold Comet startup, balance requires four validators")
		if !bytes.Equal(wholeAccountBytes, readWholeAccount("observed", checkpoint.applicationHeight, checkpoint.appHash, wantNonce, wantBalance)) {
			t.Fatal("cold process changed the read-only CLI account observation")
		}
		originalWire, err := os.ReadFile(wholeWirePath)
		if err != nil || !bytes.Equal(wholeWire, originalWire) {
			t.Fatalf("client changed the original signed wire: %v", err)
		}
		t.Logf("Whole account CLI observed nonce=1 then nonce=2 in single snapshots, stale height refused, original snapshot restored after cold startup")
		if !bytes.Equal(proofBytes, readLoopbackCometWhole(t, ctx, client, wholeWire, payload, checkpoint.blockHeight)) {
			t.Fatal("cold process changed the committed Whole proof and partial results")
		}
		t.Logf("cold Whole proof batch=%s admitted=1 rejected=1", consensus.SignedTransactionHash(wholeWire))
	}
	coldBlock, err := client.Block(ctx, &checkpoint.blockHeight)
	if err != nil || !bytes.Equal(coldBlock.BlockID.Hash, checkpoint.blockHash) {
		t.Fatalf("cold process changed the block that included the original transaction: %v", err)
	}
	stopCold()
	after, err := os.ReadFile(options.state)
	if err != nil || !bytes.Equal(committed, after) {
		t.Fatalf("cold startup changed the original block journal: %v", err)
	}
	t.Logf("single-node loopback transaction height=%d blockHash=%x applicationHeight=%d AppHash=%x",
		checkpoint.blockHeight, checkpoint.blockHash, checkpoint.applicationHeight, checkpoint.appHash)
}

type loopbackCometCheckpoint struct {
	blockHeight, applicationHeight int64
	blockHash, appHash             []byte
}

func waitLoopbackCometInitialCommit(t *testing.T, ctx context.Context, client *rpchttp.HTTP, initialHeight int64) (int64, []byte) {
	t.Helper()
	for {
		info, err := client.ABCIInfo(ctx)
		if err == nil && info.Response.LastBlockHeight >= initialHeight {
			return info.Response.LastBlockHeight, info.Response.LastBlockAppHash
		}
		select {
		case <-ctx.Done():
			t.Fatalf("wait for local initial commit: %v", ctx.Err())
		case <-time.After(30 * time.Millisecond):
		}
	}
}

func commitLoopbackCometTx(t *testing.T, ctx context.Context, client *rpchttp.HTTP, payload []byte, firstHeight int64) loopbackCometCheckpoint {
	t.Helper()
	// Submit this fixture exactly once. Connection failure leaves the attempt
	// unresolved and fails the control without replaying the transaction.
	accepted, err := client.BroadcastTxSync(ctx, payload)
	if err != nil {
		t.Fatalf("single submit outcome unresolved: %v", err)
	}
	if accepted.Code != 0 {
		t.Fatalf("normal CheckTx rejected the fixture: %d %s", accepted.Code, accepted.Log)
	}
	return waitLoopbackCometTx(t, ctx, client, payload, firstHeight)
}

func waitLoopbackCometTx(t *testing.T, ctx context.Context, client *rpchttp.HTTP, payload []byte, firstHeight int64) loopbackCometCheckpoint {
	t.Helper()
	var included int64
	var applicationHeight int64
	var blockHash, appHash []byte
	for ctx.Err() == nil {
		info, err := client.ABCIInfo(ctx)
		if err != nil {
			t.Fatal(err)
		}
		for height := firstHeight; included == 0 && height <= info.Response.LastBlockHeight; height++ {
			block, err := client.Block(ctx, &height)
			if err != nil {
				t.Fatalf("read committed local block %d: %v", height, err)
			}
			for _, tx := range block.Block.Txs {
				if bytes.Equal(tx, payload) {
					included = height
					blockHash = bytes.Clone(block.BlockID.Hash)
					break
				}
			}
		}
		// The original empty successor binds the updated app hash. With empty
		// blocks disabled, the local node then waits for more transactions.
		if included > 0 && info.Response.LastBlockHeight >= included+1 {
			applicationHeight, appHash = info.Response.LastBlockHeight, bytes.Clone(info.Response.LastBlockAppHash)
			break
		}
		select {
		case <-ctx.Done():
		case <-time.After(25 * time.Millisecond):
		}
	}
	if included == 0 || applicationHeight == 0 || len(blockHash) != 32 || len(appHash) != 32 {
		t.Fatalf("local transaction or app checkpoint did not become observable: included=%d application=%d", included, applicationHeight)
	}
	return loopbackCometCheckpoint{blockHeight: included, blockHash: blockHash, applicationHeight: applicationHeight, appHash: appHash}
}

func queryLoopbackComet(t *testing.T, ctx context.Context, client *rpchttp.HTTP, path string) []byte {
	t.Helper()
	result, err := client.ABCIQuery(ctx, path, nil)
	if err != nil {
		t.Fatalf("query local Comet path %s: %v", path, err)
	}
	if result.Response.Code != 0 {
		t.Fatalf("query local Comet path %s: %d %s", path, result.Response.Code, result.Response.Log)
	}
	return result.Response.Value
}

func loopbackCometPQAccountWires(t *testing.T, f *cometJournalFixture, activateAt uint64) ([]byte, []byte, ynxauth.RegistrationIntent) {
	t.Helper()
	network, err := hex.DecodeString(f.migration.OriginalGenesisHash)
	if err != nil {
		t.Fatal(err)
	}
	pqKey, pub, err := ynxbatch.KeyGen()
	if err != nil {
		t.Fatal(err)
	}
	defer pqKey.Destroy()
	whole := func(purpose string, messages ...[]byte) []byte {
		t.Helper()
		batch, err := ynxbatch.BatchSign(pqKey, ynxbatch.Metadata{ChainID: network, Owner: f.owner, Purpose: purpose}, messages, ynxbatch.SignOptions{Optimized: true})
		if err != nil {
			t.Fatal(err)
		}
		defer batch.Discard()
		wire, err := batch.WholeWire()
		if err != nil {
			t.Fatal(err)
		}
		return wire
	}
	intent := ynxauth.RegistrationIntent{ChainID: network, Owner: f.owner, PKA: pub.PKA, PKB: pub.PKB,
		NewRevision: 1, LedgerNonce: 1, ActivateAt: activateAt}
	message, err := intent.SigningBytes()
	if err != nil {
		t.Fatal(err)
	}
	classic := secp256k1.PrivKeyFromBytes(bytes.Repeat([]byte{63}, 32))
	defer classic.Zero()
	digest := sha256.Sum256(message)
	registration, err := (ynxauth.Migration{Intent: intent, NewKeyProof: whole(ynxauth.MigrationPurpose, message),
		ClassicPublicKey: classic.PubKey().SerializeCompressed(), ClassicSignature: ecdsa.Sign(classic, digest[:]).Serialize()}).Encode()
	if err != nil {
		t.Fatal(err)
	}
	payload, err := consensus.EncodePQTransaction(consensus.PQMigrationType, registration)
	if err != nil {
		t.Fatal(err)
	}
	transfer := func(amount, nonce uint64) []byte {
		t.Helper()
		message, err := (ynxauth.Transfer{ChainID: network, NativeChainID: uint64(f.migration.Network.ChainID),
			From: f.owner, To: f.recipient, Amount: amount, Fee: 1, Nonce: nonce}).SigningBytes()
		if err != nil {
			t.Fatal(err)
		}
		return message
	}
	return payload, whole(ynxauth.TransactionPurpose, transfer(7, 2), transfer(11, 4)), intent
}

func readLoopbackCometWhole(t *testing.T, ctx context.Context, client *rpchttp.HTTP, wire, payload []byte, height int64) []byte {
	t.Helper()
	batchHash := consensus.SignedTransactionHash(wire)
	raw := queryLoopbackComet(t, ctx, client, "/pq-batches/"+batchHash)
	var proof consensus.PQCommittedBatch
	memberHash, err := chain.PQBatchTransactionHash(batchHash, 0)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &proof); err != nil || !bytes.Equal(proof.Whole, wire) ||
		proof.ABCITransactionHash != consensus.SignedTransactionHash(payload) || proof.Height != uint64(height) || len(proof.Results) != 2 {
		t.Fatalf("committed Whole proof lost original identity or result count: %v", err)
	}
	admitted, rejected := proof.Results[0], proof.Results[1]
	if admitted.Index != 0 || admitted.Outcome != "admitted" || admitted.TransactionHash != memberHash ||
		rejected.Index != 1 || rejected.Outcome != "rejected" || rejected.TransactionHash != "" || !strings.Contains(rejected.Error, "must equal next account nonce 3") {
		t.Fatalf("committed Whole proof has unexpected partial results: %+v", proof.Results)
	}
	return raw
}
