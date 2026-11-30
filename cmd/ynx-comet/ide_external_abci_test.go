//go:build unix

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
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
	otherSeed := [32]byte{31: 72}
	otherSigner := secp256k1.PrivKeyFromBytes(otherSeed[:])
	t.Cleanup(otherSigner.Zero)
	otherOwner, err := consensus.NativeAddress(otherSigner.PubKey().SerializeCompressed())
	if err != nil {
		t.Fatal(err)
	}
	network := chain.DefaultNetworkConfig("testnet")
	devnet := chain.NewDevnet(network)
	if _, err := devnet.Faucet(owner, 100); err != nil {
		t.Fatal(err)
	}
	if _, err := devnet.Faucet(otherOwner, 100); err != nil {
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
	client := &http.Client{Transport: &http.Transport{}, Timeout: 5 * time.Second}
	t.Cleanup(client.CloseIdleConnections)
	requestWithHeaders := func(method, path, body string, status int) ([]byte, http.Header) {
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
		return raw, response.Header
	}
	request := func(method, path, body string, status int) []byte {
		t.Helper()
		raw, _ := requestWithHeaders(method, path, body, status)
		return raw
	}
	mutate := func(route string, signed []byte, expectedSigner, action string, status int) (consensus.BFTEVMReceipt, []byte) {
		t.Helper()
		body := request(http.MethodPost, route, string(signed), status)
		var response struct {
			Receipt        json.RawMessage `json:"receipt"`
			TruthfulStatus string          `json:"truthfulStatus"`
		}
		var receipt consensus.BFTEVMReceipt
		if err := json.Unmarshal(body, &response); err != nil ||
			response.TruthfulStatus != "committed-bft-contract-state" ||
			json.Unmarshal(response.Receipt, &receipt) != nil {
			t.Fatalf("invalid IDE mutation response: %s (%v)", body, err)
		}
		hash := consensus.ApplicationActionHash(signed)
		if receipt.TxHash != hash || receipt.From != expectedSigner || receipt.Action != action ||
			consensus.ValidateBFTEVMReceipt(receipt) != nil {
			t.Fatalf("IDE mutation receipt does not match the submitted bytes: %s", response.Receipt)
		}
		receiptPath := "/evm/receipts/" + hash
		committed := queryLoopbackComet(t, ctx, stack.rpc, receiptPath)
		if !bytes.Equal(response.Receipt, committed) {
			t.Fatalf("Gateway receipt differs from the committed ABCI receipt for %s", hash)
		}
		block, err := stack.rpc.Block(ctx, &receipt.BlockHeight)
		if err != nil || block == nil || block.Block == nil {
			t.Fatalf("fixture block read failed: %v", err)
		}
		for _, tx := range block.Block.Data.Txs {
			if bytes.Equal(tx, signed) {
				return receipt, committed
			}
		}
		t.Fatalf("original signed action is absent from its reported block %d", receipt.BlockHeight)
		return consensus.BFTEVMReceipt{}, nil
	}
	const catalog = "/ide/contracts"
	if empty := request(http.MethodGet, catalog, "", http.StatusOK); string(bytes.TrimSpace(empty)) != "[]" {
		t.Fatalf("empty contract catalog: %s", empty)
	}
	const summaryCatalog = catalog + "?view=summary"
	if empty, headers := requestWithHeaders(http.MethodGet, summaryCatalog, "", http.StatusOK); string(bytes.TrimSpace(empty)) != `{"contracts":[]}` || headers.Get("Link") != "" {
		t.Fatalf("empty summary catalog: %s %q", empty, headers.Get("Link"))
	}
	const firstPagePath = catalog + "?limit=1"
	if empty := request(http.MethodGet, firstPagePath, "", http.StatusOK); string(bytes.TrimSpace(empty)) != `{"contracts":[]}` {
		t.Fatalf("empty paginated contract catalog: %s", empty)
	}
	receipt, _ := mutate("/ide/deploy", wire, owner, consensus.ActionIDEContractDeploy, http.StatusCreated)
	detail := catalog + "/" + receipt.ContractAddress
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
	fullDetailPath := detail + "?view=full"
	if full := request(http.MethodGet, fullDetailPath, "", http.StatusOK); !bytes.Equal(full, detailBody) {
		t.Fatalf("explicit full detail differs from the default: %s", full)
	}
	summaryPath := detail + "?view=summary"
	summary := func(blockHeight, lastUpdatedHeight int64) []byte {
		t.Helper()
		return []byte(fmt.Sprintf(`{"address":%q,"name":%q,"deployer":%q,"runtimeMode":%q,"blockHeight":%d,"lastUpdatedHeight":%d}`,
			receipt.ContractAddress, name, owner, chain.BoundedContractRuntimeMode, blockHeight, lastUpdatedHeight))
	}
	if got := request(http.MethodGet, summaryPath, "", http.StatusOK); !bytes.Equal(bytes.TrimSpace(got), summary(receipt.BlockHeight, receipt.BlockHeight)) {
		t.Fatalf("contract summary differs from committed metadata: %s", got)
	}
	request(http.MethodGet, missing+"?view=summary", "", http.StatusNotFound)
	request(http.MethodGet, detail+"?view=unknown", "", http.StatusBadRequest)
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
	if body := request(http.MethodGet, missing+"?view=full", "", http.StatusNotFound); !bytes.Equal(body, missingBody) {
		t.Fatalf("explicit full detail changed the missing response: %s", body)
	}

	selectorJSON := `{"address":"` + receipt.ContractAddress + `","calldata":"06661abd"}`
	if !bytes.Equal(callBody, request(http.MethodPost, call, selectorJSON, http.StatusOK)) {
		t.Fatal("unprefixed four-byte selector changed the static read")
	}

	capacityCalldata := "06661abd" + strings.Repeat("00", 4096-4)
	maximumCall := func(prefix string) string {
		return `{"address":"` + receipt.ContractAddress + `","calldata":"` + prefix + capacityCalldata + `"}`
	}
	for _, prefix := range []string{"", "0x"} {
		if body := request(http.MethodPost, call, maximumCall(prefix), http.StatusOK); !bytes.Equal(body, callBody) {
			t.Fatalf("maximum calldata with prefix %q changed the counter read: %s", prefix, body)
		}
	}

	signCall := func(calldata, key string) []byte {
		t.Helper()
		payload := consensus.IDEContractCallPayload{Address: receipt.ContractAddress, Calldata: calldata, IdempotencyKey: key}
		payload.RequestHash = consensus.IDECallRequestHash(payload.Address, payload.Calldata, payload.IdempotencyKey)
		tx, err := consensus.NewSignedApplicationAction(signer, network.ChainID, consensus.ActionIDEContractCall, payload, 2)
		if err != nil {
			t.Fatal(err)
		}
		signed, err := consensus.EncodeSignedApplicationAction(tx)
		if err != nil {
			t.Fatal(err)
		}
		return signed
	}
	const execute = "/ide/execute"
	noChange := signCall("0x06661abd", "external-abci-ide-read-through-write")
	rejection := request(http.MethodPost, execute, string(noChange), http.StatusUnprocessableEntity)
	if !bytes.Contains(rejection, []byte("bounded IDE write call produced no state transition evidence")) {
		t.Fatalf("unexpected read-only action rejection: %s", rejection)
	}
	rejectedPath := "/evm/receipts/" + consensus.ApplicationActionHash(noChange)
	rejected, err := stack.rpc.ABCIQuery(ctx, rejectedPath, nil)
	if err != nil || rejected == nil || rejected.Response.Code != 1 || rejected.Response.Log != "EVM receipt not found" {
		t.Fatalf("rejected action has unexpected receipt response: %v (%v)", rejected, err)
	}
	if got := request(http.MethodPost, call, callJSON, http.StatusOK); !bytes.Equal(callBody, got) {
		t.Fatal("rejected action changed the contract")
	}

	update := signCall("0x7cf5dab0"+strings.Repeat("0", 63)+"5", "external-abci-ide-increment")
	written, writtenRaw := mutate(execute, update, owner, consensus.ActionIDEContractCall, http.StatusOK)
	updatedWord := "0x" + strings.Repeat("0", 63) + "c"
	callerTopic := "0x" + strings.Repeat("0", 24) + strings.TrimPrefix(owner, "0x")
	if written.To != receipt.ContractAddress || written.EncodedResult != updatedWord ||
		len(written.StorageWrites) != 1 || written.StorageWrites[0].NewValue != updatedWord ||
		len(written.Logs) != 1 || len(written.Logs[0].Topics) != 2 ||
		written.Logs[0].Topics[1] != callerTopic || written.Logs[0].Data != updatedWord {
		t.Fatalf("unexpected committed counter change: %s", writtenRaw)
	}
	detailBody = request(http.MethodGet, detail, "", http.StatusOK)
	if err := json.Unmarshal(detailBody, &contract); err != nil || contract.LastCallTxHash != written.TxHash ||
		contract.LastUpdatedHeight != written.BlockHeight ||
		contract.RuntimeStorage["0x"+strings.Repeat("0", 64)] != updatedWord {
		t.Fatalf("contract detail does not match committed write: %s (%v)", detailBody, err)
	}
	updatedSummary := request(http.MethodGet, summaryPath, "", http.StatusOK)
	if !bytes.Equal(bytes.TrimSpace(updatedSummary), summary(receipt.BlockHeight, written.BlockHeight)) {
		t.Fatalf("contract summary differs after committed write: %s", updatedSummary)
	}
	callBody = request(http.MethodPost, call, callJSON, http.StatusOK)
	if err := json.Unmarshal(callBody, &result); err != nil || result.Address != receipt.ContractAddress ||
		result.EncodedResult != updatedWord || result.OpcodeStepCount <= 0 {
		t.Fatalf("static read does not match updated storage: %s (%v)", callBody, err)
	}
	callerJSON := `{"address":"` + receipt.ContractAddress + `","calldata":"06661abd","caller":"` + owner + `"}`
	callerBody := request(http.MethodPost, call, callerJSON, http.StatusOK)
	var withCaller struct {
		Address, Caller, EncodedResult string
	}
	if err := json.Unmarshal(callerBody, &withCaller); err != nil || withCaller.Address != result.Address ||
		withCaller.Caller != owner || withCaller.EncodedResult != updatedWord {
		t.Fatalf("unexpected static result with explicit caller: %s (%v)", callerBody, err)
	}
	catalogBody := request(http.MethodGet, catalog, "", http.StatusOK)
	var listed []json.RawMessage
	if err := json.Unmarshal(catalogBody, &listed); err != nil || len(listed) != 1 ||
		!bytes.Equal(listed[0], bytes.TrimSpace(detailBody)) {
		t.Fatalf("contract catalog differs from the committed detail: %s (%v)", catalogBody, err)
	}
	deploy.IdempotencyKey = "external-abci-ide-second-deploy"
	deploy.RequestHash = consensus.IDEDeployRequestHash(deploy.Name, deploy.Source, deploy.DeployedBytecode, deploy.ConstructorArgs, deploy.IdempotencyKey)
	secondTx, err := consensus.NewSignedApplicationAction(signer, network.ChainID, consensus.ActionIDEContractDeploy, deploy, 3)
	if err != nil {
		t.Fatal(err)
	}
	secondWire, err := consensus.EncodeSignedApplicationAction(secondTx)
	if err != nil {
		t.Fatal(err)
	}
	second, _ := mutate("/ide/deploy", secondWire, owner, consensus.ActionIDEContractDeploy, http.StatusCreated)
	firstAddress, lastAddress := receipt.ContractAddress, second.ContractAddress
	if firstAddress > lastAddress {
		firstAddress, lastAddress = lastAddress, firstAddress
	}
	firstPageBody := request(http.MethodGet, firstPagePath, "", http.StatusOK)
	wantFirst := `{"contracts":[{"address":"` + firstAddress + `","name":"` + name + `"}],"nextAfter":"` + firstAddress + `"}`
	if string(bytes.TrimSpace(firstPageBody)) != wantFirst {
		t.Fatalf("wrong first catalog page: %s", firstPageBody)
	}
	secondPagePath := firstPagePath + "&after=" + firstAddress
	secondPageBody := request(http.MethodGet, secondPagePath, "", http.StatusOK)
	wantSecond := `{"contracts":[{"address":"` + lastAddress + `","name":"` + name + `"}]}`
	if string(bytes.TrimSpace(secondPageBody)) != wantSecond || firstAddress == lastAddress {
		t.Fatalf("wrong final catalog page: %s", secondPageBody)
	}
	copiedCursorPath := firstPagePath + "&after=%200X" + strings.ToUpper(firstAddress[2:]) + "%20"
	if got := request(http.MethodGet, copiedCursorPath, "", http.StatusOK); !bytes.Equal(got, secondPageBody) {
		t.Fatalf("copied address cursor returned a different page: %s", got)
	}
	const missingNamePath = catalog + "?limit=1&name=MissingCounter"
	if body := request(http.MethodGet, missingNamePath, "", http.StatusOK); string(bytes.TrimSpace(body)) != `{"contracts":[]}` {
		t.Fatalf("name filter returned unrelated contracts: %s", body)
	}
	firstNamedPath := firstPagePath + "&name=" + name
	const nextSuffix = `>; rel="next"`
	namedFirst, firstHeaders := requestWithHeaders(http.MethodGet, firstNamedPath, "", http.StatusOK)
	next := firstHeaders.Get("Link")
	nextPath := catalog + "?after=" + firstAddress + "&limit=1&name=" + name
	if want := "<" + nextPath + nextSuffix; next != want {
		t.Fatalf("named catalog next link = %q, want %q", next, want)
	}
	t.Logf("named catalog continuation: %s", next)
	namedLast, lastHeaders := requestWithHeaders(http.MethodGet, next[1:len(next)-len(nextSuffix)], "", http.StatusOK)
	if !bytes.Equal(firstPageBody, namedFirst) || !bytes.Equal(secondPageBody, namedLast) || lastHeaders.Get("Link") != "" {
		t.Fatal("name filter changed matching catalog pages")
	}
	prefixLength := 3
	for firstAddress[:prefixLength] == lastAddress[:prefixLength] {
		prefixLength++
	}
	prefixPath := firstPagePath + "&name=" + name + "&prefix=" + firstAddress[:prefixLength]
	prefixBody, prefixHeaders := requestWithHeaders(http.MethodGet, prefixPath, "", http.StatusOK)
	wantPrefix := `{"contracts":[{"address":"` + firstAddress + `","name":"` + name + `"}]}`
	if string(bytes.TrimSpace(prefixBody)) != wantPrefix || prefixHeaders.Get("Link") != "" {
		t.Fatalf("prefix returned an unrelated contract or continuation: %s", prefixBody)
	}
	exactPrefixPath := summaryCatalog + "&prefix=" + firstAddress
	exactPrefixBody, exactPrefixHeaders := requestWithHeaders(http.MethodGet, exactPrefixPath, "", http.StatusOK)
	if string(bytes.TrimSpace(exactPrefixBody)) != wantPrefix || exactPrefixHeaders.Get("Link") != "" {
		t.Fatalf("full address prefix with the default page size returned %s %q", exactPrefixBody, exactPrefixHeaders.Get("Link"))
	}
	if body := request(http.MethodGet, prefixPath+"&after="+firstAddress, "", http.StatusOK); string(bytes.TrimSpace(body)) != `{"contracts":[]}` {
		t.Fatalf("prefix continued past its matching range: %s", body)
	}
	request(http.MethodGet, catalog+"?prefix=0xg", "", http.StatusBadRequest)
	request(http.MethodGet, catalog+"?limit=0", "", http.StatusBadRequest)
	request(http.MethodGet, catalog+"?after=unknown", "", http.StatusBadRequest)
	request(http.MethodGet, catalog+"?after=%20", "", http.StatusBadRequest)
	malformed := request(http.MethodGet, catalog+"?limit=%", "", http.StatusBadRequest)
	if string(bytes.TrimSpace(malformed)) != `{"error":"invalid IDE contract list query"}` {
		t.Fatalf("malformed contract catalog query: %s", malformed)
	}
	escapedName := firstPagePath + "&name=%53" + name[1:]
	if !bytes.Equal(namedFirst, request(http.MethodGet, escapedName, "", http.StatusOK)) {
		t.Fatal("URL encoding changed the catalog name filter")
	}
	deploy.IdempotencyKey = "external-abci-ide-other-deployer"
	deploy.RequestHash = consensus.IDEDeployRequestHash(deploy.Name, deploy.Source, deploy.DeployedBytecode, deploy.ConstructorArgs, deploy.IdempotencyKey)
	otherTx, err := consensus.NewSignedApplicationAction(otherSigner, network.ChainID, consensus.ActionIDEContractDeploy, deploy, 1)
	if err != nil {
		t.Fatal(err)
	}
	otherWire, err := consensus.EncodeSignedApplicationAction(otherTx)
	if err != nil {
		t.Fatal(err)
	}
	third, _ := mutate("/ide/deploy", otherWire, otherOwner, consensus.ActionIDEContractDeploy, http.StatusCreated)
	catalogBody = request(http.MethodGet, catalog, "", http.StatusOK)
	firstPageBody = request(http.MethodGet, firstPagePath, "", http.StatusOK)
	namedFirst, firstHeaders = requestWithHeaders(http.MethodGet, firstNamedPath, "", http.StatusOK)
	newNamedNext := firstHeaders.Get("Link")
	if !strings.HasPrefix(newNamedNext, "<"+catalog+"?") || !strings.HasSuffix(newNamedNext, nextSuffix) {
		t.Fatalf("missing named continuation after third deploy: %q", newNamedNext)
	}
	newNamedPath := newNamedNext[1 : len(newNamedNext)-len(nextSuffix)]
	namedLast, lastHeaders = requestWithHeaders(http.MethodGet, newNamedPath, "", http.StatusOK)
	secondPageBody = request(http.MethodGet, secondPagePath, "", http.StatusOK)
	prefixBody = request(http.MethodGet, prefixPath, "", http.StatusOK)

	defaultSummaryCatalog, defaultSummaryHeaders := requestWithHeaders(http.MethodGet, summaryCatalog, "", http.StatusOK)
	if explicit := request(http.MethodGet, catalog+"?limit=50", "", http.StatusOK); !bytes.Equal(defaultSummaryCatalog, explicit) ||
		bytes.Contains(defaultSummaryCatalog, []byte("deployedBytecode")) || defaultSummaryHeaders.Get("Link") != "" {
		t.Fatalf("default summary catalog differs from the lightweight first page: %s", defaultSummaryCatalog)
	}
	const summaryFiltered = summaryCatalog + "&limit=1&name=SampleEVMWriteCounter"
	summaryCatalogFirst, summaryCatalogHeaders := requestWithHeaders(http.MethodGet, summaryFiltered, "", http.StatusOK)
	summaryCatalogNext := newNamedPath + "&view=summary"
	summaryCatalogLink := "<" + summaryCatalogNext + nextSuffix
	if !bytes.Equal(summaryCatalogFirst, namedFirst) || summaryCatalogHeaders.Get("Link") != summaryCatalogLink {
		t.Fatalf("summary catalog continuation returned %s %q", summaryCatalogFirst, summaryCatalogHeaders.Get("Link"))
	}
	summaryCatalogSecond := request(http.MethodGet, summaryCatalogNext, "", http.StatusOK)
	if !bytes.Equal(summaryCatalogSecond, namedLast) {
		t.Fatalf("summary catalog continuation did not preserve the filter: %s", summaryCatalogSecond)
	}

	const namePrefixPath = firstPagePath + "&namePrefix=SampleEVM"
	namePrefixFirst, namePrefixHeaders := requestWithHeaders(http.MethodGet, namePrefixPath, "", http.StatusOK)
	namePrefixNext := strings.Replace(newNamedPath, "&name="+name, "&namePrefix=SampleEVM", 1)
	namePrefixLink := "<" + namePrefixNext + nextSuffix
	if !bytes.Equal(namePrefixFirst, namedFirst) || namePrefixHeaders.Get("Link") != namePrefixLink {
		t.Fatalf("unexpected name prefix page: %s %q", namePrefixFirst, namePrefixHeaders.Get("Link"))
	}
	namePrefixSecond := request(http.MethodGet, namePrefixNext, "", http.StatusOK)
	if !bytes.Equal(namePrefixSecond, namedLast) {
		t.Fatalf("name prefix continuation returned %s", namePrefixSecond)
	}
	if body := request(http.MethodGet, catalog+"?namePrefix=sampleEVM", "", http.StatusOK); string(bytes.TrimSpace(body)) != `{"contracts":[]}` {
		t.Fatalf("case-sensitive name prefix returned %s", body)
	}
	disjointNames := catalog + "?name=" + name + "&namePrefix=Other"
	disjointBody, disjointHeaders := requestWithHeaders(http.MethodGet, disjointNames, "", http.StatusOK)
	if string(bytes.TrimSpace(disjointBody)) != `{"contracts":[]}` || disjointHeaders.Get("Link") != "" {
		t.Fatalf("disjoint name filters returned %s %q", disjointBody, disjointHeaders.Get("Link"))
	}
	combinedBody, combinedHeaders := requestWithHeaders(http.MethodGet, namePrefixPath+"&name="+name, "", http.StatusOK)
	combinedLink := strings.Replace(namePrefixLink, "&namePrefix=", "&name="+name+"&namePrefix=", 1)
	if !bytes.Equal(combinedBody, namePrefixFirst) || combinedHeaders.Get("Link") != combinedLink {
		t.Fatalf("compatible name filters returned %s %q", combinedBody, combinedHeaders.Get("Link"))
	}
	request(http.MethodGet, catalog+"?namePrefix=%20", "", http.StatusBadRequest)
	request(http.MethodGet, catalog+"?namePrefix="+strings.Repeat("s", 65), "", http.StatusBadRequest)

	projectionPath := catalog + "?limit=2&includeDeployer=true"
	projectionBody, projectionHeaders := requestWithHeaders(http.MethodGet, projectionPath, "", http.StatusOK)
	var projection struct {
		Contracts []consensus.IDEContractSummary
		NextAfter string
	}
	deployers := map[string]string{firstAddress: owner, lastAddress: owner, third.ContractAddress: otherOwner}
	if err := json.Unmarshal(projectionBody, &projection); err != nil || len(projection.Contracts) != 2 ||
		projection.NextAfter != projection.Contracts[1].Address {
		t.Fatalf("invalid projected page: %s (%v)", projectionBody, err)
	}
	for _, row := range projection.Contracts {
		if row.Name != name || row.Deployer == "" || deployers[row.Address] != row.Deployer {
			t.Fatalf("wrong summary for %s: %+v", row.Address, row)
		}
		delete(deployers, row.Address)
	}
	projectionNext := catalog + "?after=" + projection.NextAfter + "&includeDeployer=true&limit=2"
	projectionLink := projectionHeaders.Get("Link")
	if projectionLink != "<"+projectionNext+nextSuffix {
		t.Fatalf("deployer projection continuation = %q, want %q", projectionLink, projectionNext)
	}
	projectedLast, projectedLastHeaders := requestWithHeaders(http.MethodGet, projectionLink[1:len(projectionLink)-len(nextSuffix)], "", http.StatusOK)
	var lastProjection struct {
		Contracts []consensus.IDEContractSummary
		NextAfter string
	}
	if err := json.Unmarshal(projectedLast, &lastProjection); err != nil || len(lastProjection.Contracts) != 1 ||
		lastProjection.NextAfter != "" || projectedLastHeaders.Get("Link") != "" {
		t.Fatalf("invalid final projected page: %s (%v)", projectedLast, err)
	}
	lastRow := lastProjection.Contracts[0]
	if lastRow.Name != name || lastRow.Deployer == "" || deployers[lastRow.Address] != lastRow.Deployer {
		t.Fatalf("wrong final projected contract: %+v", lastRow)
	}
	if body := request(http.MethodGet, firstPagePath+"&includeDeployer=false", "", http.StatusOK); !bytes.Equal(body, firstPageBody) {
		t.Fatal("false deployer projection changed the default page")
	}
	request(http.MethodGet, catalog+"?includeDeployer=yes", "", http.StatusBadRequest)

	deployerPath := firstNamedPath + "&deployer=0x" + strings.ToUpper(owner[2:])
	firstOwned, ownedHeaders := requestWithHeaders(http.MethodGet, deployerPath, "", http.StatusOK)
	ownedPath := catalog + "?after=" + firstAddress + "&deployer=" + owner + "&limit=1&name=" + name
	ownedLink := ownedHeaders.Get("Link")
	if ownedLink != "<"+ownedPath+nextSuffix {
		t.Fatalf("deployer catalog continuation = %q, want %q", ownedLink, ownedPath)
	}
	ownedRow := func(address, signer string) string {
		return `{"address":"` + address + `","name":"` + name + `","deployer":"` + signer + `"}`
	}
	if got := string(bytes.TrimSpace(firstOwned)); got != `{"contracts":[`+ownedRow(firstAddress, owner)+`],"nextAfter":"`+firstAddress+`"}` {
		t.Fatalf("wrong first deployer page: %s", got)
	}
	lastOwned, ownedLastHeaders := requestWithHeaders(http.MethodGet, ownedLink[1:len(ownedLink)-len(nextSuffix)], "", http.StatusOK)
	if got := string(bytes.TrimSpace(lastOwned)); got != `{"contracts":[`+ownedRow(lastAddress, owner)+`]}` || ownedLastHeaders.Get("Link") != "" {
		t.Fatalf("wrong final deployer page: %s", got)
	}
	otherPath := catalog + "?deployer=" + otherOwner
	otherBody := request(http.MethodGet, otherPath, "", http.StatusOK)
	if got := string(bytes.TrimSpace(otherBody)); got != `{"contracts":[`+ownedRow(third.ContractAddress, otherOwner)+`]}` {
		t.Fatalf("wrong alternate deployer page: %s", got)
	}
	if body := request(http.MethodGet, firstPagePath+"&deployer=0x"+strings.Repeat("f", 40), "", http.StatusOK); string(bytes.TrimSpace(body)) != `{"contracts":[]}` {
		t.Fatalf("missing deployer returned contracts: %s", body)
	}
	request(http.MethodGet, catalog+"?deployer=", "", http.StatusBadRequest)

	stack.stopComet()
	detailUnavailable := request(http.MethodGet, detail, "", http.StatusBadGateway)
	catalogUnavailable := request(http.MethodGet, catalog, "", http.StatusBadGateway)
	callUnavailable := request(http.MethodPost, call, callJSON, http.StatusBadGateway)
	if string(bytes.TrimSpace(detailUnavailable)) != `{"error":"IDE contract lookup unavailable"}` ||
		string(bytes.TrimSpace(catalogUnavailable)) != `{"error":"IDE contract list unavailable"}` ||
		string(bytes.TrimSpace(callUnavailable)) != `{"error":"IDE call unavailable"}` {
		t.Fatalf("unexpected offline bodies: %s / %s / %s", detailUnavailable, catalogUnavailable, callUnavailable)
	}
	stack.stopABCI()
	stack.restart(third.BlockHeight)

	if coldReceipt := queryLoopbackComet(t, ctx, stack.rpc, "/evm/receipts/"+written.TxHash); !bytes.Equal(writtenRaw, coldReceipt) {
		t.Fatal("cold restart changed the committed write receipt")
	}
	coldSummaryCatalog, coldSummaryHeaders := requestWithHeaders(http.MethodGet, summaryFiltered, "", http.StatusOK)
	if !bytes.Equal(coldSummaryCatalog, summaryCatalogFirst) || coldSummaryHeaders.Get("Link") != summaryCatalogLink ||
		!bytes.Equal(request(http.MethodGet, summaryCatalogNext, "", http.StatusOK), summaryCatalogSecond) ||
		!bytes.Equal(request(http.MethodGet, summaryCatalog, "", http.StatusOK), defaultSummaryCatalog) {
		t.Fatal("cold restart changed the summary catalog or its continuation")
	}
	coldExactPrefix, coldExactHeaders := requestWithHeaders(http.MethodGet, exactPrefixPath, "", http.StatusOK)
	if !bytes.Equal(coldExactPrefix, exactPrefixBody) || coldExactHeaders.Get("Link") != "" {
		t.Fatal("cold restart changed the full-address prefix page")
	}
	coldDisjoint, coldDisjointHeaders := requestWithHeaders(http.MethodGet, disjointNames, "", http.StatusOK)
	if !bytes.Equal(coldDisjoint, disjointBody) || coldDisjointHeaders.Get("Link") != "" {
		t.Fatal("cold restart changed the disjoint-name empty page")
	}
	coldNamePrefix, coldNamePrefixHeaders := requestWithHeaders(http.MethodGet, namePrefixPath, "", http.StatusOK)
	if !bytes.Equal(coldNamePrefix, namePrefixFirst) || coldNamePrefixHeaders.Get("Link") != namePrefixLink ||
		!bytes.Equal(namePrefixSecond, request(http.MethodGet, namePrefixNext, "", http.StatusOK)) {
		t.Fatal("cold restart changed name prefix pagination")
	}
	coldProjected, coldProjectedHeaders := requestWithHeaders(http.MethodGet, projectionPath, "", http.StatusOK)
	coldProjectedLast, coldProjectedLastHeaders := requestWithHeaders(http.MethodGet, projectionNext, "", http.StatusOK)
	if !bytes.Equal(coldProjected, projectionBody) || coldProjectedHeaders.Get("Link") != projectionLink ||
		!bytes.Equal(coldProjectedLast, projectedLast) || coldProjectedLastHeaders.Get("Link") != "" {
		t.Fatal("cold restart changed the projected deployer pages")
	}
	coldOwned, coldOwnedHeaders := requestWithHeaders(http.MethodGet, deployerPath, "", http.StatusOK)
	coldLastOwned, coldLastOwnedHeaders := requestWithHeaders(http.MethodGet, ownedPath, "", http.StatusOK)
	if !bytes.Equal(coldOwned, firstOwned) || coldOwnedHeaders.Get("Link") != ownedLink ||
		!bytes.Equal(coldLastOwned, lastOwned) || coldLastOwnedHeaders.Get("Link") != "" ||
		!bytes.Equal(otherBody, request(http.MethodGet, otherPath, "", http.StatusOK)) {
		t.Fatal("cold restart changed deployer-filtered pages or their continuation")
	}
	coldNamedFirst, coldFirstHeaders := requestWithHeaders(http.MethodGet, firstNamedPath, "", http.StatusOK)
	coldNamedLast, coldLastHeaders := requestWithHeaders(http.MethodGet, newNamedPath, "", http.StatusOK)
	if !bytes.Equal(namedFirst, coldNamedFirst) || coldFirstHeaders.Get("Link") != newNamedNext ||
		!bytes.Equal(namedLast, coldNamedLast) || coldLastHeaders.Get("Link") != lastHeaders.Get("Link") {
		t.Fatal("cold restart changed the named catalog continuation")
	}
	if !bytes.Equal(detailBody, request(http.MethodGet, detail, "", http.StatusOK)) ||
		!bytes.Equal(detailBody, request(http.MethodGet, fullDetailPath, "", http.StatusOK)) ||
		!bytes.Equal(catalogBody, request(http.MethodGet, catalog, "", http.StatusOK)) ||
		!bytes.Equal(firstPageBody, request(http.MethodGet, firstPagePath, "", http.StatusOK)) ||
		!bytes.Equal(secondPageBody, request(http.MethodGet, secondPagePath, "", http.StatusOK)) ||
		!bytes.Equal(secondPageBody, request(http.MethodGet, copiedCursorPath, "", http.StatusOK)) ||
		!bytes.Equal(prefixBody, request(http.MethodGet, prefixPath, "", http.StatusOK)) ||
		!bytes.Equal(callBody, request(http.MethodPost, call, callJSON, http.StatusOK)) ||
		!bytes.Equal(callBody, request(http.MethodPost, call, selectorJSON, http.StatusOK)) ||
		!bytes.Equal(callBody, request(http.MethodPost, call, maximumCall(""), http.StatusOK)) ||
		!bytes.Equal(callBody, request(http.MethodPost, call, maximumCall("0x"), http.StatusOK)) ||
		!bytes.Equal(callerBody, request(http.MethodPost, call, callerJSON, http.StatusOK)) ||
		!bytes.Equal(missingBody, request(http.MethodGet, missing, "", http.StatusNotFound)) {
		t.Fatal("cold restart changed an IDE read")
	}
	if !bytes.Equal(updatedSummary, request(http.MethodGet, summaryPath, "", http.StatusOK)) {
		t.Fatal("cold restart changed the contract summary")
	}
	stack.stopGateway()
	stack.stopComet()
	stack.stopABCI()
}
