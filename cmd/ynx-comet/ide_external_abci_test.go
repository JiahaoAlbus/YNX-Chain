//go:build unix

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/decred/dcrd/dcrec/secp256k1/v4"
)

func TestIDEReadsAcrossExternalABCIColdRestart(t *testing.T) {
	comet := buildLoopbackCometTestTool(t, "YNX_COMET_STARTUP_TEST_BINARY", "ynx-comet", ".")
	abci := buildLoopbackCometTestTool(t, "YNX_ABCI_STARTUP_TEST_BINARY", "ynx-abci", "../ynx-abci")
	gateway := buildLoopbackCometTestTool(t, "YNX_BFT_GATEWAY_STARTUP_TEST_BINARY", "ynx-bft-gatewayd", "../ynx-bft-gatewayd")
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	t.Cleanup(cancel)

	// This public fixture and all of its state are created in the test.
	seed := [32]byte{31: 71}
	signer := secp256k1.PrivKeyFromBytes(seed[:])
	t.Cleanup(signer.Zero)
	owner, err := consensus.NativeAddress(signer.PubKey().SerializeCompressed())
	if err != nil {
		t.Fatal(err)
	}
	network := chain.DefaultNetworkConfig("testnet")
	devnet := chain.NewDevnet(network)
	if _, err := devnet.Faucet(owner, 100); err != nil {
		t.Fatal(err)
	}
	devnet.ProduceBlock()
	migration, err := devnet.ExportConsensusMigrationState()
	if err != nil {
		t.Fatal(err)
	}
	const name = "SampleEVMWriteCounter"
	source, err := os.ReadFile(filepath.Join("..", "..", "contracts", "devtools", name+".sol"))
	if err != nil {
		t.Fatal(err)
	}
	rawArtifact, err := os.ReadFile(filepath.Join("..", "..", "artifacts", "contracts", "devtools", name+".sol", name+".json"))
	if err != nil {
		t.Fatal(err)
	}
	var artifact struct{ DeployedBytecode string }
	if err := json.Unmarshal(rawArtifact, &artifact); err != nil {
		t.Fatal(err)
	}
	deploy := consensus.IDEContractDeployPayload{
		Name: name, Source: strings.TrimSpace(string(source)), DeployedBytecode: artifact.DeployedBytecode,
		ConstructorArgs: []string{"7"}, IdempotencyKey: "external-abci-ide-deploy",
	}
	deploy.RequestHash = consensus.IDEDeployRequestHash(deploy.Name, deploy.Source, deploy.DeployedBytecode, deploy.ConstructorArgs, deploy.IdempotencyKey)
	tx, err := consensus.NewSignedApplicationAction(signer, network.ChainID, consensus.ActionIDEContractDeploy, deploy, 1)
	if err != nil {
		t.Fatal(err)
	}
	wire, err := consensus.EncodeSignedApplicationAction(tx)
	if err != nil {
		t.Fatal(err)
	}

	stack := startExternalABCIStack(t, ctx, migration, comet, abci, gateway)
	commit, err := stack.rpc.BroadcastTxCommit(ctx, wire)
	if err != nil || commit.CheckTx.Code != 0 || commit.TxResult.Code != 0 {
		t.Fatalf("isolated fixture deployment failed: %v (%v)", commit, err)
	}
	rawReceipt := queryLoopbackComet(t, ctx, stack.rpc, "/evm/receipts/"+consensus.ApplicationActionHash(wire))
	var receipt consensus.BFTEVMReceipt
	if err := json.Unmarshal(rawReceipt, &receipt); err != nil || !consensus.IsNativeAddress(receipt.ContractAddress) {
		t.Fatalf("read fixture deployment receipt: %s (%v)", rawReceipt, err)
	}
	client := &http.Client{Transport: &http.Transport{}, Timeout: 5 * time.Second}
	t.Cleanup(client.CloseIdleConnections)
	request := func(method, path, body string, status int) []byte {
		t.Helper()
		req, err := http.NewRequestWithContext(ctx, method, stack.gatewayURL+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		if method == http.MethodPost {
			req.Header.Set("Content-Type", "application/json")
		}
		response, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		raw, err := io.ReadAll(response.Body)
		if err != nil || response.StatusCode != status {
			t.Fatalf("%s %s status=%d, want %d: %s (%v)", method, path, response.StatusCode, status, raw, err)
		}
		t.Logf("%s %s status=%d body=%s", method, path, status, bytes.TrimSpace(raw))
		return raw
	}
	detail := "/ide/contracts/" + receipt.ContractAddress
	callJSON := `{"address":"` + receipt.ContractAddress + `","calldata":"0x06661abd"}`
	const call = "/ide/call"
	missing := "/ide/contracts/0x" + strings.Repeat("a", 40)

	detailBody := request(http.MethodGet, detail, "", http.StatusOK)
	var contract consensus.BFTContract
	if err := json.Unmarshal(detailBody, &contract); err != nil || contract.TxHash != receipt.TxHash ||
		contract.Address != receipt.ContractAddress || contract.Name != name ||
		contract.RuntimeStorage["0x"+strings.Repeat("0", 64)] != "0x"+strings.Repeat("0", 63)+"7" {
		t.Fatalf("contract detail does not match committed fixture: %s (%v)", detailBody, err)
	}
	callBody := request(http.MethodPost, call, callJSON, http.StatusOK)
	var result struct {
		Address, EncodedResult string
		OpcodeStepCount        int
	}
	if err := json.Unmarshal(callBody, &result); err != nil || result.Address != receipt.ContractAddress ||
		result.EncodedResult != "0x"+strings.Repeat("0", 63)+"7" || result.OpcodeStepCount <= 0 {
		t.Fatalf("static read does not match committed storage: %s (%v)", callBody, err)
	}
	missingBody := request(http.MethodGet, missing, "", http.StatusNotFound)

	selectorJSON := `{"address":"` + receipt.ContractAddress + `","calldata":"06661abd"}`
	if !bytes.Equal(callBody, request(http.MethodPost, call, selectorJSON, http.StatusOK)) {
		t.Fatal("unprefixed four-byte selector changed the static read")
	}

	stack.stopComet()
	detailUnavailable := request(http.MethodGet, detail, "", http.StatusBadGateway)
	callUnavailable := request(http.MethodPost, call, callJSON, http.StatusBadGateway)
	if string(bytes.TrimSpace(detailUnavailable)) != `{"error":"IDE contract lookup unavailable"}` ||
		string(bytes.TrimSpace(callUnavailable)) != `{"error":"IDE call unavailable"}` {
		t.Fatalf("unexpected offline bodies: %s / %s", detailUnavailable, callUnavailable)
	}
	stack.stopABCI()
	stack.restart(commit.Height)

	if !bytes.Equal(detailBody, request(http.MethodGet, detail, "", http.StatusOK)) ||
		!bytes.Equal(callBody, request(http.MethodPost, call, callJSON, http.StatusOK)) ||
		!bytes.Equal(callBody, request(http.MethodPost, call, selectorJSON, http.StatusOK)) ||
		!bytes.Equal(missingBody, request(http.MethodGet, missing, "", http.StatusNotFound)) {
		t.Fatal("cold restart changed an IDE read")
	}
	stack.stopGateway()
	stack.stopComet()
	stack.stopABCI()
}
