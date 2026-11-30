//go:build unix

package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	rpchttp "github.com/cometbft/cometbft/rpc/client/http"
)

type loopbackWalletGateway struct {
	endpoint string
	client   *http.Client
	nextID   int
	stop     func()
}

func startLoopbackWalletGateway(t *testing.T, ctx context.Context, binary, cometRPC string, options ...string) *loopbackWalletGateway {
	t.Helper()
	reserved, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	address := reserved.Addr().String()
	if err := reserved.Close(); err != nil {
		t.Fatal(err)
	}
	args := []string{"-http", address, "-comet-rpc", cometRPC, "-public-cutover-authorized=false"}
	args = append(args, options...)
	stop := startLoopbackTestProcess(t, ctx, binary, args, os.Interrupt, func(probe context.Context) error {
		conn, err := (&net.Dialer{}).DialContext(probe, "tcp", address)
		if err != nil {
			return err
		}
		return conn.Close()
	})
	return &loopbackWalletGateway{
		endpoint: "http://" + address + "/evm",
		stop:     stop,
		client: &http.Client{Timeout: 3 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		}},
	}
}

type walletGatewayRPCResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      int             `json:"id"`
	Result  json.RawMessage `json:"result"`
	Error   *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func (g *loopbackWalletGateway) read(t *testing.T, ctx context.Context, method string, params ...string) walletGatewayRPCResponse {
	t.Helper()
	g.nextID++
	if params == nil {
		params = []string{}
	}
	body, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": g.nextID, "method": method, "params": params})
	if err != nil {
		t.Fatal(err)
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, g.endpoint, bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set("Content-Type", "application/json")
	response, err := g.client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var rpc walletGatewayRPCResponse
	if err := json.NewDecoder(response.Body).Decode(&rpc); err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != http.StatusOK || rpc.JSONRPC != "2.0" || rpc.ID != g.nextID || (len(rpc.Result) == 0) == (rpc.Error == nil) {
		t.Fatalf("unexpected Wallet Gateway envelope for %s: HTTP %s result=%s error=%+v", method, response.Status, rpc.Result, rpc.Error)
	}
	return rpc
}

func (g *loopbackWalletGateway) readBootstrap(t *testing.T, ctx context.Context, path string, status int, limit int64) (http.Header, []byte) {
	t.Helper()
	return g.readJSONHTTP(t, ctx, path, status, limit, true)
}

func (g *loopbackWalletGateway) readJSONHTTP(t *testing.T, ctx context.Context, path string, status int, limit int64, noStore bool) (http.Header, []byte) {
	t.Helper()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimSuffix(g.endpoint, "/evm")+path, nil)
	if err != nil {
		t.Fatal(err)
	}
	response, err := g.client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil || len(raw) == 0 || int64(len(raw)) > limit || response.StatusCode != status ||
		response.Header.Get("Content-Type") != "application/json" || noStore && response.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("unexpected Gateway read %s: HTTP %d, %d bytes, %v", path, response.StatusCode, len(raw), err)
	}
	return response.Header, raw
}

// Export only public HTTP observations made by this disposable loopback test.
func captureWalletAuthorizationHTTP(t *testing.T, stage, route, network string, status int, headers http.Header, body []byte) {
	t.Helper()
	captureWalletPublicHTTP(t, "YNX_WALLET_AUTHORIZATION_PUBLIC_EVIDENCE_DIR", stage, route, network, status, headers, body)
}

func captureWalletPublicHTTP(t *testing.T, env, stage, route, network string, status int, headers http.Header, body []byte) {
	t.Helper()
	receipt := struct {
		Route           string      `json:"route"`
		ExpectedNetwork string      `json:"expectedNetwork"`
		Status          int         `json:"status"`
		Headers         http.Header `json:"headers"`
		Body            []byte      `json:"bodyBase64"`
	}{Route: route, ExpectedNetwork: network, Status: status, Headers: headers, Body: body}
	writeWalletPublicEvidence(t, os.Getenv(env), stage+".json", receipt)
}

func writeWalletPublicEvidence(t *testing.T, dir, name string, value any) {
	t.Helper()
	if dir == "" {
		return
	}
	file, err := os.OpenFile(filepath.Join(dir, name), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		t.Fatalf("open new public Wallet receipt: %v", err)
	}
	encodeErr := json.NewEncoder(file).Encode(value)
	closeErr := file.Close()
	if encodeErr != nil || closeErr != nil {
		t.Fatalf("write public Wallet receipt: %v, close: %v", encodeErr, closeErr)
	}
}

func (g *loopbackWalletGateway) checkRegisteredAuthorization(t *testing.T, ctx context.Context, client *rpchttp.HTTP, chainID int64, at loopbackCometCheckpoint, registeredAt uint64, intent ynxauth.RegistrationIntent, nonce uint64, committedStatus string) []byte {
	t.Helper()
	route := "/accounts/" + intent.Owner + "/authorization"
	network := hex.EncodeToString(intent.ChainID)
	headers, raw := g.readBootstrap(t, ctx, route, http.StatusOK, consensus.MaxPQWalletQueryBytes+1)
	var view consensus.PQWalletAccountView
	if err := json.Unmarshal(raw, &view); err != nil {
		t.Fatalf("decode Gateway Wallet authorization: %v", err)
	}
	if err := consensus.ValidatePQWalletAccountView(view, intent.Owner); err != nil {
		t.Fatalf("invalid Gateway Wallet authorization: %v", err)
	}
	if view.NativeChainID != chainID || view.NetworkID != network ||
		view.CommittedHeight != at.applicationHeight || view.CommittedAppHash != hex.EncodeToString(at.appHash) ||
		view.ExecutionHeight != uint64(at.applicationHeight+1) || view.LedgerNonce != nonce ||
		view.AuthorizationStatus != "active" || !view.PQSigningEnabled ||
		view.CommittedAuthorizationStatus != committedStatus || view.CommittedPQSigningEnabled != (committedStatus == "active") ||
		view.Policy == nil || len(view.Policy.Records) != 1 || len(view.Policy.Revocations) != 0 {
		t.Fatalf("Gateway Wallet authorization did not match the committed checkpoint or next execution policy: height=%d nonce=%d committed=%s next=%s", view.CommittedHeight, view.LedgerNonce, view.CommittedAuthorizationStatus, view.AuthorizationStatus)
	}
	record := view.Policy.Records[0]
	if record.Owner != intent.Owner || record.Revision != intent.NewRevision || record.LedgerNonce != intent.LedgerNonce ||
		record.RegisteredAt != registeredAt || record.ActiveFrom != intent.ActivateAt ||
		!bytes.Equal(record.PKA, intent.PKA) || !bytes.Equal(record.PKB, intent.PKB) {
		t.Fatal("Gateway Wallet authorization changed the original registration record")
	}
	application := queryLoopbackComet(t, ctx, client, consensus.PQWalletAuthorizationPath+intent.Owner)
	if raw[len(raw)-1] != '\n' || !bytes.Equal(raw[:len(raw)-1], application) {
		t.Fatal("Gateway Wallet authorization changed the committed ABCI wire projection")
	}
	captureWalletAuthorizationHTTP(t, filepath.Base(t.Name()), route, network, http.StatusOK, headers, raw)
	t.Logf("Gateway Wallet authorization matched the original registration and ABCI bytes at height=%d nonce=%d committed=%s next=%s", view.CommittedHeight, view.LedgerNonce, view.CommittedAuthorizationStatus, view.AuthorizationStatus)
	return raw
}

func (g *loopbackWalletGateway) checkUnavailableAuthorization(t *testing.T, ctx context.Context, owner, network, stage string) {
	t.Helper()
	route := "/accounts/" + owner + "/authorization"
	headers, raw := g.readBootstrap(t, ctx, route, http.StatusBadGateway, 4096)
	var failure map[string]string
	if err := json.Unmarshal(raw, &failure); err != nil || len(failure) != 1 || failure["error"] == "" {
		t.Fatalf("Gateway returned authorization data with Comet stopped: %s (%v)", raw, err)
	}
	captureWalletAuthorizationHTTP(t, stage, route, network, http.StatusBadGateway, headers, raw)
	t.Log("Gateway Wallet authorization unavailable with Comet stopped: HTTP 502")
}

func (g *loopbackWalletGateway) checkNativeBootstrap(t *testing.T, ctx context.Context, source []byte, chainID int64, pins consensus.ConsensusBootstrapPins, height int64, appHash string) []byte {
	t.Helper()
	headers, genesis := g.readBootstrap(t, ctx, "/node/consensus-genesis", http.StatusOK, consensus.MaxCometGenesisBytes)
	digest := sha256.Sum256(genesis)
	if !bytes.Equal(genesis, source) || hex.EncodeToString(digest[:]) != pins.CometGenesisSHA256 ||
		headers.Get("X-YNX-Comet-Genesis-SHA256") != pins.CometGenesisSHA256 ||
		headers.Get("X-YNX-Observation-Height") != strconv.FormatInt(height, 10) {
		t.Fatal("Gateway did not return the original pinned Genesis bytes and observation height")
	}
	_, raw := g.readBootstrap(t, ctx, "/node/native-transfer-metadata", http.StatusOK, 16<<10)
	var response struct {
		Metadata            chain.NativeTransferMetadata
		Source              string
		Identity            consensus.PQWalletIdentityView
		IndependentFinality *bool
	}
	if err := json.Unmarshal(raw, &response); err != nil || response.Source != "configured-abci-bootstrap" ||
		response.IndependentFinality == nil || *response.IndependentFinality ||
		chain.ValidateNativeTransferMetadata(response.Metadata, chainID, pins.OriginalGenesisHash) != nil ||
		consensus.ValidatePQWalletIdentityView(response.Identity, height) != nil ||
		response.Identity.NativeChainID != chainID || response.Identity.NativeGenesisHash != pins.OriginalGenesisHash ||
		response.Identity.CometGenesisSHA256 != pins.CometGenesisSHA256 ||
		response.Identity.MigrationStateHash != pins.MigrationStateHash || response.Identity.CurrentStateAppHash != appHash {
		t.Fatalf("native metadata did not bind to the original bootstrap and application checkpoint: %s (%v)", raw, err)
	}
	t.Logf("Gateway native bootstrap: genesis SHA-256=%x height=%d appHash=%s metadata SHA-256=%x",
		digest, height, appHash, sha256.Sum256(raw))
	return raw
}

func (g *loopbackWalletGateway) checkUnavailableNativeBootstrap(t *testing.T, ctx context.Context) {
	t.Helper()
	for _, path := range []string{"/node/consensus-genesis", "/node/native-transfer-metadata"} {
		headers, raw := g.readBootstrap(t, ctx, path, http.StatusBadGateway, 4096)
		var body map[string]string
		if err := json.Unmarshal(raw, &body); err != nil || len(body) != 1 || body["error"] == "" ||
			headers.Get("X-YNX-Comet-Genesis-SHA256") != "" || headers.Get("X-YNX-Observation-Height") != "" {
			t.Fatalf("Gateway returned bootstrap data with Comet stopped at %s: %s", path, raw)
		}
		t.Logf("Gateway native bootstrap unavailable: GET %s returned HTTP 502", path)
	}
}

func (g *loopbackWalletGateway) checkAccountReads(t *testing.T, ctx context.Context, owner string, expected consensus.ConsensusBootstrapPins, checkpoint loopbackCometCheckpoint) json.RawMessage {
	t.Helper()
	chainID := g.read(t, ctx, "eth_chainId")
	if string(chainID.Result) != `"0x1917"` {
		t.Fatalf("Wallet Gateway chain ID differs: %s %+v", chainID.Result, chainID.Error)
	}
	fee := g.read(t, ctx, "ynx_getFeeModel")
	var model struct {
		Version, ChainID, TransactionType, Scope string
		FeeYNXT, FeeWei, AmountQuantumWei        string
		Gas, GasPrice                            string
		Enabled, FullEVM, EIP1559                bool
		Decimals                                 int
		Observation                              consensus.EthereumOriginalObservation `json:"ynxBFTObservation"`
	}
	if err := json.Unmarshal(fee.Result, &model); err != nil || !model.Enabled ||
		model.Version != "ynx-ethereum-native-v1" || model.ChainID != "0x1917" || model.TransactionType != "0x0" ||
		model.FeeYNXT != "1" || model.FeeWei != "0xde0b6b3a7640000" || model.AmountQuantumWei != model.FeeWei ||
		model.Decimals != 18 || model.Scope != "whole-YNXT plain native transfers" ||
		model.Gas != "0x61a8" || model.GasPrice != "0x246139ca8000" || model.FullEVM || model.EIP1559 ||
		consensus.ValidateEthereumOriginalObservation(model.Observation, checkpoint.applicationHeight) != nil ||
		model.Observation.NativeGenesisHash != expected.OriginalGenesisHash ||
		model.Observation.CometGenesisSHA256 != expected.CometGenesisSHA256 ||
		model.Observation.MigrationStateHash != expected.MigrationStateHash ||
		model.Observation.CommittedAppHash != hex.EncodeToString(checkpoint.appHash) {
		t.Fatalf("Wallet Gateway fee model differs from committed Comet state: %s %+v", fee.Result, fee.Error)
	}
	persistence := model.Observation.PersistenceObservation
	if persistence == nil || !persistence.Persistence || persistence.Storage != "block-journal-v2" ||
		persistence.StateHeight != checkpoint.applicationHeight || persistence.StateAppHash != model.Observation.CommittedAppHash {
		t.Fatalf("Wallet Gateway omitted or changed the committed application persistence observation: %+v", persistence)
	}
	t.Logf("Wallet Gateway application persistence storage=%s height=%d appHash=%s",
		persistence.Storage, persistence.StateHeight, persistence.StateAppHash)
	balance := g.read(t, ctx, "eth_getBalance", owner, "latest")
	if balance.Error == nil || balance.Error.Code != -32602 || !strings.Contains(balance.Error.Message, "expected 4 CometBFT validators, got 1") {
		t.Fatalf("Wallet Gateway did not preserve the validator prerequisite: %s %+v", balance.Result, balance.Error)
	}
	pins := url.Values{
		"nativeGenesisHash":  {expected.OriginalGenesisHash},
		"cometGenesisSHA256": {expected.CometGenesisSHA256},
		"migrationStateHash": {expected.MigrationStateHash},
	}
	path := strings.TrimSuffix(g.endpoint, "/evm") + "/accounts/" + owner + "/committed-observation?" + pins.Encode()
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, path, nil)
	if err != nil {
		t.Fatal(err)
	}
	response, err := g.client.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	var gate struct{ Error string }
	if err := json.NewDecoder(response.Body).Decode(&gate); err != nil ||
		response.StatusCode != http.StatusBadGateway || gate.Error != "expected 4 CometBFT validators, got 1" {
		t.Fatalf("Wallet committed observation failed to apply the four-validator gate: HTTP %s %q %v", response.Status, gate.Error, err)
	}
	t.Log("Wallet committed account observation retained the four-validator gate")
	durability := g.read(t, ctx, "ynx_getDurabilityModel")
	if durability.Error == nil || durability.Error.Code != -32601 {
		t.Fatalf("Wallet Gateway unexpectedly advertises a durability model: %s %+v", durability.Result, durability.Error)
	}
	return fee.Result
}

func (g *loopbackWalletGateway) checkUnavailablePersistence(t *testing.T, ctx context.Context, journalPath string, checkpoint loopbackCometCheckpoint) {
	t.Helper()
	// The fixture is idle and keeps the complete test journal for restoration.
	heldPath := journalPath + ".held-for-read"
	if err := os.Rename(journalPath, heldPath); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := os.Rename(heldPath, journalPath); err != nil {
			t.Errorf("restore the original test journal: %v", err)
		}
	}()
	fee := g.read(t, ctx, "ynx_getFeeModel")
	var result struct {
		Observation consensus.EthereumOriginalObservation `json:"ynxBFTObservation"`
	}
	if err := json.Unmarshal(fee.Result, &result); err != nil {
		t.Fatalf("read Wallet Gateway with unavailable test journal: %s %+v", fee.Result, fee.Error)
	}
	view := result.Observation
	persistence := view.PersistenceObservation
	if consensus.ValidateEthereumOriginalObservation(view, checkpoint.applicationHeight) != nil ||
		view.CommittedAppHash != hex.EncodeToString(checkpoint.appHash) || persistence == nil ||
		persistence.Persistence || persistence.PersistenceError != "source_unavailable" {
		t.Fatalf("Wallet Gateway lost the unavailable checkpoint cause: %+v", persistence)
	}
	t.Log("Wallet Gateway retained source_unavailable without confirming persistence")
}
