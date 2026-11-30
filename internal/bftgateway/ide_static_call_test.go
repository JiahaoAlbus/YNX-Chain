package bftgateway

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	abci "github.com/cometbft/cometbft/abci/types"
	"github.com/decred/dcrd/dcrec/secp256k1/v4"
)

func TestGatewayIDEStaticCallDistinguishesRejectionFromUnavailable(t *testing.T) {
	ctx := context.Background()
	key := secp256k1.PrivKeyFromBytes(append(make([]byte, 31), 71))
	signer, err := consensus.NativeAddress(key.PubKey().SerializeCompressed())
	if err != nil {
		t.Fatal(err)
	}
	devnet := chain.NewDevnet(chain.DefaultNetworkConfig("testnet"))
	if _, err := devnet.Faucet(signer, 100); err != nil {
		t.Fatal(err)
	}
	devnet.ProduceBlock()
	migration, err := devnet.ExportConsensusMigrationState()
	if err != nil {
		t.Fatal(err)
	}
	statePath := filepath.Join(t.TempDir(), "state.json")
	app, err := consensus.NewPersistentApplication(migration, statePath)
	if err != nil {
		t.Fatal(err)
	}
	source, bytecode := gatewayBoundedFixture(t)
	deploy := consensus.IDEContractDeployPayload{
		Name: "SampleEVMWriteCounter", Source: source, DeployedBytecode: bytecode,
		ConstructorArgs: []string{"7"}, IdempotencyKey: "read-fixture-deploy",
	}
	deploy.RequestHash = consensus.IDEDeployRequestHash(deploy.Name, deploy.Source, deploy.DeployedBytecode, deploy.ConstructorArgs, deploy.IdempotencyKey)
	raw := signedIDEFixture(t, key, consensus.ActionIDEContractDeploy, deploy, 1)
	height := int64(migration.Height) + 1
	block, err := app.FinalizeBlock(ctx, &abci.RequestFinalizeBlock{Height: height, Time: time.Unix(1783872000, 0), Txs: [][]byte{raw}})
	if err != nil || len(block.TxResults) != 1 || block.TxResults[0].Code != 0 {
		t.Fatalf("fixture deployment failed: %v %v", block, err)
	}
	if _, err := app.Commit(ctx, &abci.RequestCommit{}); err != nil {
		t.Fatal(err)
	}
	receipt, err := app.Query(ctx, &abci.RequestQuery{Path: "/evm/receipts/" + consensus.ApplicationActionHash(raw)})
	if err != nil {
		t.Fatal(err)
	}
	var deployed consensus.BFTEVMReceipt
	if receipt.Code != 0 || json.Unmarshal(receipt.Value, &deployed) != nil || !consensus.IsNativeAddress(deployed.ContractAddress) {
		t.Fatalf("fixture receipt missing: %v", receipt)
	}
	cold, err := consensus.NewPersistentApplication(migration, statePath)
	if err != nil {
		t.Fatal(err)
	}
	reply := func(address, result, runtimeMode string, steps float64, sourceAnchor string) string {
		t.Helper()
		doc := map[string]any{"address": address, "encodedResult": result, "runtimeMode": runtimeMode, "opcodeStepCount": steps}
		if sourceAnchor != "" {
			doc["sourceAnchor"] = sourceAnchor
		}
		payload, err := json.Marshal(doc)
		if err != nil {
			t.Fatal(err)
		}
		return fmt.Sprintf(`{"result":{"response":{"value":%q}}}`, base64.StdEncoding.EncodeToString(payload))
	}
	nativeCaller, err := accountaddress.Encode(signer)
	if err != nil {
		t.Fatal(err)
	}
	badCallerChecksum := nativeCaller[:len(nativeCaller)-1] + "q"
	if badCallerChecksum == nativeCaller {
		badCallerChecksum = nativeCaller[:len(nativeCaller)-1] + "p"
	}
	nativeTarget, err := accountaddress.Encode(deployed.ContractAddress)
	if err != nil {
		t.Fatal(err)
	}
	badChecksum := nativeTarget[:len(nativeTarget)-1] + "q"
	if badChecksum == nativeTarget {
		badChecksum = nativeTarget[:len(nativeTarget)-1] + "p"
	}
	limitCalldata := "06661abd" + strings.Repeat("00", 4096-4)
	for _, tc := range []struct {
		name, address, calldata, rawReply, message, sourceAnchor, caller, queryAddress, queryCaller string
		app                                                                                         *consensus.Application
		upstream, status                                                                            int
	}{
		{name: "live", address: deployed.ContractAddress, calldata: "0x06661abd", app: app, status: 200},
		{name: "cold", address: deployed.ContractAddress, calldata: "0x06661abd", app: cold, status: 200},
		{name: "native-target-live", address: nativeTarget, queryAddress: deployed.ContractAddress, calldata: "0x06661abd", app: app, status: 200},
		{name: "native-target-uppercase-cold", address: " " + strings.ToUpper(nativeTarget) + " ", queryAddress: deployed.ContractAddress, calldata: "06661abd", caller: signer, app: cold, status: 200},
		{name: "native-target-mixed-case", address: "Y" + nativeTarget[1:], calldata: "0x06661abd", status: 400, message: "canonical contract address and bounded calldata are required"},
		{name: "native-target-bad-checksum", address: badChecksum, calldata: "0x06661abd", status: 400, message: "canonical contract address and bounded calldata are required"},
		{name: "native-target-wrong-result", address: nativeTarget, queryAddress: deployed.ContractAddress, calldata: "0x06661abd", upstream: 200, status: 502, message: "ABCI IDE call result mismatch", rawReply: reply("0x"+strings.Repeat("b", 40), "0x", chain.BoundedContractRuntimeMode, 45, "")},
		{name: "imported-success-fields", address: deployed.ContractAddress, calldata: "0x06661abd", upstream: 200, status: 200, sourceAnchor: "fixture-source", rawReply: reply(deployed.ContractAddress, "0x"+strings.Repeat("0", 63)+"7", chain.BoundedContractRuntimeMode, 45, "fixture-source")},
		{name: "missing", address: "0x" + strings.Repeat("a", 40), calldata: "0x06661abd", app: cold, status: 422, message: "IDE contract not found"},
		{name: "static-write-rejected", address: deployed.ContractAddress, calldata: "0x7cf5dab0" + strings.Repeat("0", 63) + "1", app: cold, status: 422, message: "bounded IDE call failed: SSTORE is not allowed in local staticcall subset"},
		{name: "imported-selector-rejected", address: deployed.ContractAddress, calldata: "0x06661abd", upstream: 200, status: 422, message: "imported static call failed: source contract does not admit this static selector", rawReply: `{"result":{"response":{"code":1,"log":"imported static call failed: source contract does not admit this static selector"}}}`},
		{name: "transport-failure", address: deployed.ContractAddress, calldata: "0x06661abd", upstream: 503, status: 502, message: "IDE call unavailable"},
		{name: "unexpected-abci-error", address: deployed.ContractAddress, calldata: "0x06661abd", upstream: 200, status: 502, message: "IDE call unavailable", rawReply: `{"result":{"response":{"code":1,"log":"application indisponible"}}}`},
		{name: "wrong-abci-code", address: deployed.ContractAddress, calldata: "0x06661abd", upstream: 200, status: 502, message: "IDE call unavailable", rawReply: `{"result":{"response":{"code":2,"log":"IDE contract not found"}}}`},
		{name: "bad-abci-value", address: deployed.ContractAddress, calldata: "0x06661abd", upstream: 200, status: 502, message: "IDE call unavailable", rawReply: `{"result":{"response":{"value":"!"}}}`},
		{name: "missing-result-fields", address: deployed.ContractAddress, calldata: "0x06661abd", upstream: 200, status: 502, message: "ABCI IDE call result mismatch", rawReply: `{"result":{"response":{"value":"e30="}}}`},
		{name: "other-contract-result", address: deployed.ContractAddress, calldata: "0x06661abd", upstream: 200, status: 502, message: "ABCI IDE call result mismatch", rawReply: reply("0x"+strings.Repeat("b", 40), "0x", chain.BoundedContractRuntimeMode, 45, "")},
		{name: "other-runtime-mode", address: deployed.ContractAddress, calldata: "0x06661abd", upstream: 200, status: 502, message: "ABCI IDE call result mismatch", rawReply: reply(deployed.ContractAddress, "0x", "other", 45, "")},
		{name: "invalid-result-data", address: deployed.ContractAddress, calldata: "0x06661abd", upstream: 200, status: 502, message: "ABCI IDE call result mismatch", rawReply: reply(deployed.ContractAddress, "not hex", chain.BoundedContractRuntimeMode, 45, "")},
		{name: "non-integer-step-count", address: deployed.ContractAddress, calldata: "0x06661abd", upstream: 200, status: 502, message: "ABCI IDE call result mismatch", rawReply: reply(deployed.ContractAddress, "0x", chain.BoundedContractRuntimeMode, 0.5, "")},
		{name: "normalized-calldata", address: strings.ToUpper(deployed.ContractAddress), calldata: " 0X06661ABD ", app: cold, status: 200},
		{name: "maximum-calldata-prefixed", address: deployed.ContractAddress, calldata: "0x" + limitCalldata, app: cold, status: 200},
		{name: "maximum-calldata-bare", address: deployed.ContractAddress, calldata: limitCalldata, app: cold, status: 200},
		{name: "over-maximum-calldata-prefixed", address: deployed.ContractAddress, calldata: "0x" + limitCalldata + "00", app: cold, status: 400, message: "canonical contract address and bounded calldata are required"},
		{name: "over-maximum-calldata-bare", address: deployed.ContractAddress, calldata: limitCalldata + "00", app: cold, status: 400, message: "canonical contract address and bounded calldata are required"},
		{name: "long-unprefixed-calldata", address: deployed.ContractAddress, calldata: "06661abd00", app: cold, status: 200},
		{name: "invalid-calldata-hex", address: deployed.ContractAddress, calldata: "0x06661abg", app: cold, status: 400, message: "canonical contract address and bounded calldata are required"},
		{name: "normalized-explicit-caller", address: deployed.ContractAddress, calldata: "06661abd", caller: " " + strings.ToUpper(signer) + " ", app: cold, status: 200},
		{name: "native-caller-lowercase", address: deployed.ContractAddress, calldata: "06661abd", caller: nativeCaller, queryCaller: signer, app: app, status: 200},
		{name: "native-caller-uppercase-cold", address: nativeTarget, queryAddress: deployed.ContractAddress, calldata: "06661abd", caller: " " + strings.ToUpper(nativeCaller) + " ", queryCaller: signer, app: cold, status: 200},
		{name: "native-caller-mixed-case", address: deployed.ContractAddress, calldata: "06661abd", caller: "Y" + nativeCaller[1:], status: 400, message: "canonical caller address is required"},
		{name: "native-caller-bad-checksum", address: deployed.ContractAddress, calldata: "06661abd", caller: badCallerChecksum, status: 400, message: "canonical caller address is required"},
		{name: "invalid-explicit-caller", address: deployed.ContractAddress, calldata: "06661abd", caller: "invalid", status: 400, message: "canonical caller address is required"},
		{name: "missing-caller-in-response", address: deployed.ContractAddress, calldata: "0x06661abd", caller: signer, upstream: 200, status: 502, message: "ABCI IDE call result mismatch", rawReply: reply(deployed.ContractAddress, "0x", chain.BoundedContractRuntimeMode, 45, "")},
		{name: "caller-does-not-enable-write", address: deployed.ContractAddress, calldata: "0x7cf5dab0" + strings.Repeat("0", 63) + "1", caller: signer, app: cold, status: 422, message: "bounded IDE call failed: SSTORE is not allowed in local staticcall subset"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fixture := newABCICometFixture(t, tc.app, height)
			var upstreamCalls atomic.Int32
			queryAddress := tc.queryAddress
			if queryAddress == "" {
				queryAddress = strings.ToLower(tc.address)
			}
			path := "/ide/call/" + queryAddress + "/" + strings.ToLower(strings.TrimSpace(tc.calldata))
			caller := tc.queryCaller
			if caller == "" {
				caller = strings.ToLower(strings.TrimSpace(tc.caller))
			}
			if caller != "" {
				path = "/ide/call-as/" + queryAddress + "/" + caller + "/" + strings.ToLower(strings.TrimSpace(tc.calldata))
			}
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				upstreamCalls.Add(1)
				if r.URL.Path != "/abci_query" || r.URL.Query().Get("path") != fmt.Sprintf("%q", path) {
					t.Errorf("unexpected Comet request: %s", r.URL)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				if tc.app != nil {
					fixture.ServeHTTP(w, r)
					return
				}
				w.WriteHeader(tc.upstream)
				fmt.Fprint(w, tc.rawReply)
			}))
			defer upstream.Close()
			gateway, err := New(Config{CometRPCURL: upstream.URL})
			if err != nil {
				t.Fatal(err)
			}
			body := fmt.Sprintf(`{"address":%q,"calldata":%q}`, tc.address, tc.calldata)
			if tc.caller != "" {
				body = strings.TrimSuffix(body, "}") + fmt.Sprintf(`,"caller":%q}`, tc.caller)
			}
			response := httptest.NewRecorder()
			gateway.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/ide/call", strings.NewReader(body)))
			wantCalls := int32(1)
			if tc.status == http.StatusBadRequest {
				wantCalls = 0
			}
			if response.Code != tc.status || upstreamCalls.Load() != wantCalls {
				t.Fatalf("status = %d, want %d, upstream calls = %d, want %d: %s", response.Code, tc.status, upstreamCalls.Load(), wantCalls, response.Body)
			}
			if tc.status == http.StatusOK {
				var result map[string]any
				if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil || result["address"] != deployed.ContractAddress ||
					result["encodedResult"] != "0x"+strings.Repeat("0", 63)+"7" || result["runtimeMode"] != chain.BoundedContractRuntimeMode {
					t.Fatalf("unexpected result: %s (%v)", response.Body, err)
				}
				if tc.sourceAnchor != "" && result["sourceAnchor"] != tc.sourceAnchor {
					t.Fatalf("missing source anchor: %s", response.Body)
				}
				if caller != "" && result["caller"] != caller {
					t.Fatalf("missing or different caller: %s", response.Body)
				}
			} else {
				var result map[string]string
				if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil || len(result) != 1 || result["error"] != tc.message {
					t.Fatalf("unexpected error: %s (%v)", response.Body, err)
				}
			}
			t.Logf("HTTP status=%d response=%s", response.Code, strings.TrimSpace(response.Body.String()))
		})
	}
}
