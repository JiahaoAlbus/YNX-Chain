//go:build unix

package main

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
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

func (g *loopbackWalletGateway) checkAccountReads(t *testing.T, ctx context.Context, owner, genesis string, checkpoint loopbackCometCheckpoint) json.RawMessage {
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
		model.Observation.NativeGenesisHash != genesis || model.Observation.CommittedAppHash != hex.EncodeToString(checkpoint.appHash) {
		t.Fatalf("Wallet Gateway fee model differs from committed Comet state: %s %+v", fee.Result, fee.Error)
	}
	balance := g.read(t, ctx, "eth_getBalance", owner, "latest")
	if balance.Error == nil || balance.Error.Code != -32602 || !strings.Contains(balance.Error.Message, "expected 4 CometBFT validators, got 1") {
		t.Fatalf("Wallet Gateway did not preserve the validator prerequisite: %s %+v", balance.Result, balance.Error)
	}
	durability := g.read(t, ctx, "ynx_getDurabilityModel")
	if durability.Error == nil || durability.Error.Code != -32601 {
		t.Fatalf("Wallet Gateway unexpectedly advertises a durability model: %s %+v", durability.Result, durability.Error)
	}
	return fee.Result
}
