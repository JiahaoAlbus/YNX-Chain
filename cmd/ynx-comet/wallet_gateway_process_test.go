//go:build unix

package main

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
)

type loopbackWalletGateway struct {
	endpoint string
	client   *http.Client
	nextID   int
}

func startLoopbackWalletGateway(t *testing.T, ctx context.Context, binary, cometRPC string) *loopbackWalletGateway {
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
	startLoopbackTestProcess(t, ctx, binary, args, os.Interrupt, func(probe context.Context) error {
		conn, err := (&net.Dialer{}).DialContext(probe, "tcp", address)
		if err != nil {
			return err
		}
		return conn.Close()
	})
	return &loopbackWalletGateway{
		endpoint: "http://" + address + "/evm",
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
