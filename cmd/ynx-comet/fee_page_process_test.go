//go:build unix

package main

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	cmtconfig "github.com/cometbft/cometbft/config"
	rpchttp "github.com/cometbft/cometbft/rpc/client/http"
	cmttypes "github.com/cometbft/cometbft/types"
	"github.com/decred/dcrd/dcrec/secp256k1/v4"
)

func TestFeePageAcrossExternalABCIColdRestart(t *testing.T) {
	comet := buildLoopbackCometTestTool(t, "YNX_COMET_STARTUP_TEST_BINARY", "ynx-comet", ".")
	abci := buildLoopbackCometTestTool(t, "YNX_ABCI_STARTUP_TEST_BINARY", "ynx-abci", "../ynx-abci")
	gateway := buildLoopbackCometTestTool(t, "YNX_BFT_GATEWAY_STARTUP_TEST_BINARY", "ynx-bft-gatewayd", "../ynx-bft-gatewayd")
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	t.Cleanup(cancel)

	// Public fixture accounts exist only in this test's devnet.
	devnet := chain.NewDevnet(chain.DefaultNetworkConfig("testnet"))
	keys := [2]*secp256k1.PrivateKey{}
	payers := [2]string{}
	for i := range keys {
		seed := [32]byte{31: byte(125 + i)}
		keys[i] = secp256k1.PrivKeyFromBytes(seed[:])
		var err error
		payers[i], err = consensus.NativeAddress(keys[i].PubKey().SerializeCompressed())
		if err != nil {
			t.Fatal(err)
		}
		if _, err := devnet.Faucet(payers[i], 1_000); err != nil {
			t.Fatal(err)
		}
	}
	devnet.ProduceBlock()
	migration, err := devnet.ExportConsensusMigrationState()
	if err != nil {
		t.Fatal(err)
	}
	stack := startExternalABCIStack(t, ctx, migration, comet, abci, gateway)
	rpc, gatewayURL := stack.rpc, stack.gatewayURL

	nonces := [2]uint64{}
	submit := func(owner int) string {
		t.Helper()
		nonces[owner]++
		tx, err := consensus.NewSignedTransfer(keys[owner], migration.Network.ChainID, "0x0000000000000000000000000000000000000123", 2, nonces[owner])
		if err != nil {
			t.Fatal(err)
		}
		wire, err := consensus.EncodeSignedTransaction(tx)
		if err != nil {
			t.Fatal(err)
		}
		result, err := rpc.BroadcastTxCommit(ctx, wire)
		if err != nil {
			t.Fatalf("single fixture submission unresolved: %v", err)
		}
		if result.CheckTx.Code != 0 || result.TxResult.Code != 0 {
			t.Fatalf("local fixture rejected: %+v", result)
		}
		return consensus.SignedTransactionHash(wire)
	}
	oldest, other, older := submit(0), submit(1), submit(0)
	newer, newest := submit(0), submit(0)
	client := &http.Client{Transport: &http.Transport{}, Timeout: 5 * time.Second}
	t.Cleanup(client.CloseIdleConnections)
	type feeResponse struct {
		body []byte
		link string
	}
	getPath := func(path string, wantStatus int) feeResponse {
		t.Helper()
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, gatewayURL+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		raw, err := io.ReadAll(resp.Body)
		if err != nil || resp.StatusCode != wantStatus {
			t.Fatalf("fees HTTP %d (expected %d): %s (%v)", resp.StatusCode, wantStatus, raw, err)
		}
		return feeResponse{body: raw, link: resp.Header.Get("Link")}
	}
	get := func(query string, wantStatus int) feeResponse {
		t.Helper()
		return getPath("/economics/fees?"+query, wantStatus)
	}
	type feePage struct {
		Events     []consensus.BFTFeeEvent
		NextBefore string
		Coverage   struct {
			Matched, Total int
		}
	}
	decode := func(raw []byte) feePage {
		t.Helper()
		var page feePage
		if err := json.Unmarshal(raw, &page); err != nil {
			t.Fatal(err)
		}
		return page
	}
	hashes := func(page feePage) []string {
		result := make([]string, 0, len(page.Events))
		for _, event := range page.Events {
			result = append(result, event.TxHash)
		}
		return result
	}
	filter := url.Values{"payer": {payers[0]}, "limit": {"2"}}.Encode()
	firstResponse := get(filter, http.StatusOK)
	first := decode(firstResponse.body)
	if !reflect.DeepEqual(hashes(first), []string{newer, newest}) || first.NextBefore != first.Events[0].ID ||
		first.Coverage.Matched != 4 || first.Coverage.Total != 5 {
		t.Fatalf("unexpected first page: %+v", first)
	}
	otherPage := decode(get(url.Values{"payer": {payers[1]}, "limit": {"1"}}.Encode(), http.StatusOK).body)
	if !reflect.DeepEqual(hashes(otherPage), []string{other}) {
		t.Fatalf("unexpected other-payer page: %+v", otherPage)
	}
	submit(1)
	nextQuery := url.Values{"before": {first.NextBefore}, "limit": {"2"}, "payer": {payers[0]}}.Encode()
	wantLink := "</economics/fees?" + nextQuery + `>; rel="next"`
	if firstResponse.link != wantLink {
		t.Fatalf("fee continuation Link = %q, want %q", firstResponse.link, wantLink)
	}
	continuation := strings.TrimSuffix(strings.TrimPrefix(firstResponse.link, "<"), `>; rel="next"`)
	oldPage := getPath(continuation, http.StatusOK)
	paged := decode(oldPage.body)
	if !reflect.DeepEqual(hashes(paged), []string{oldest, older}) || paged.NextBefore != "" ||
		paged.Coverage.Matched != 2 || paged.Coverage.Total != 6 || oldPage.link != "" {
		t.Fatalf("unexpected continuation: %+v", paged)
	}
	get(filter+"&before="+url.QueryEscape(otherPage.Events[0].ID), http.StatusBadRequest)
	recentPage := get(filter, http.StatusOK)
	if recentPage.link != wantLink {
		t.Fatalf("fee continuation Link changed after another payer's transaction: %q", recentPage.link)
	}
	detailPath := "/economics/fees/" + first.Events[0].ID
	detail := getPath(detailPath, http.StatusOK).body
	var reply struct {
		Event consensus.BFTFeeEvent
	}
	if err := json.Unmarshal(detail, &reply); err != nil || reply.Event != first.Events[0] {
		t.Fatalf("fee detail did not match the committed page: %s (%v)", detail, err)
	}
	const missingPath = "/economics/fees/fee_ffffffffffffffffffffffff"
	getPath(missingPath, http.StatusNotFound)
	lastHeight, _ := waitLoopbackCometInitialCommit(t, ctx, rpc, int64(migration.Height)+1)
	stack.stopComet()
	getPath(detailPath, http.StatusBadGateway)
	var unavailable struct {
		Error   string
		Source  string
		Failure bool
	}
	offline := get(filter, http.StatusBadGateway)
	if err := json.Unmarshal(offline.body, &unavailable); err != nil ||
		unavailable.Error != "fee history lookup unavailable" || unavailable.Source != "ynx-consensus-abci" || !unavailable.Failure || offline.link != "" {
		t.Fatalf("unexpected offline fee response: %+v (%v)", unavailable, err)
	}
	stack.stopABCI()
	stack.restart(lastHeight)

	reopenedPage := get(filter, http.StatusOK)
	reopenedContinuation := getPath(continuation, http.StatusOK)
	if !bytes.Equal(recentPage.body, reopenedPage.body) || recentPage.link != reopenedPage.link ||
		!bytes.Equal(oldPage.body, reopenedContinuation.body) || oldPage.link != reopenedContinuation.link {
		t.Fatal("cold restart changed the fee page or continuation response")
	}
	if !bytes.Equal(detail, getPath(detailPath, http.StatusOK).body) {
		t.Fatal("cold restart changed the fee detail response")
	}
	getPath(missingPath, http.StatusNotFound)
	stack.stopGateway()
	stack.stopComet()
	stack.stopABCI()
}

type externalABCIStack struct {
	rpc                              *rpchttp.HTTP
	gatewayURL                       string
	stopABCI, stopComet, stopGateway func()
	restart                          func(int64)
}

func startExternalABCIStack(t *testing.T, ctx context.Context, migration chain.ConsensusMigrationState, comet, abci, gateway string) *externalABCIStack {
	t.Helper()
	migrationBytes, err := migration.CanonicalJSON()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	migrationPath := filepath.Join(dir, "migration.json")
	if err := os.WriteFile(migrationPath, migrationBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	initialHeight := int64(migration.Height + 1)
	nodeDir := filepath.Join(dir, "comet")
	init := exec.CommandContext(ctx, comet, "init", "--home", nodeDir)
	init.Env = []string{}
	if log, err := init.CombinedOutput(); err != nil {
		t.Fatalf("isolated Comet init: %v\n%s", err, log)
	}
	config := cmtconfig.DefaultConfig().SetRoot(nodeDir)
	genesis, err := cmttypes.GenesisDocFromFile(config.GenesisFile())
	if err != nil {
		t.Fatal(err)
	}
	if len(genesis.Validators) != 1 {
		t.Fatal("expected one isolated validator")
	}
	appHash, err := hex.DecodeString(migration.StateHash)
	if err != nil {
		t.Fatal(err)
	}
	genesis.ChainID, genesis.InitialHeight, genesis.AppHash = "ynx_6423-1", initialHeight, appHash
	if err := genesis.SaveAs(config.GenesisFile()); err != nil {
		t.Fatal(err)
	}

	var addresses [3]string
	var reservations [3]net.Listener
	for i := range reservations {
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = listener.Close() })
		reservations[i], addresses[i] = listener, listener.Addr().String()
	}
	for _, listener := range reservations {
		if err := listener.Close(); err != nil {
			t.Fatal(err)
		}
	}
	config.ProxyApp = "tcp://" + addresses[0]
	config.RPC.ListenAddress = "tcp://" + addresses[1]
	config.P2P.ListenAddress = "tcp://127.0.0.1:0"
	config.P2P.PexReactor, config.P2P.Seeds, config.P2P.PersistentPeers = false, "", ""
	config.Consensus.TimeoutCommit = 150 * time.Millisecond
	cmtconfig.WriteConfigFile(filepath.Join(nodeDir, "config", "config.toml"), config)
	rpcURL, gatewayURL := "http://"+addresses[1], "http://"+addresses[2]
	rpc, err := rpchttp.New(rpcURL, "/websocket")
	if err != nil {
		t.Fatal(err)
	}
	ready := func(address string) func(context.Context) error {
		return func(probe context.Context) error {
			conn, err := (&net.Dialer{}).DialContext(probe, "tcp", address)
			if err == nil {
				err = conn.Close()
			}
			return err
		}
	}
	abciArgs := []string{"--listen", config.ProxyApp, "--migration-state", migrationPath, "--state", filepath.Join(dir, "application.json")}
	cometArgs := []string{"start", "--home", nodeDir}
	stopABCI := startLoopbackTestProcess(t, ctx, abci, abciArgs, syscall.SIGTERM, ready(addresses[0]))
	stopComet := startLoopbackCometProcess(t, ctx, comet, cometArgs, rpc)
	waitLoopbackCometInitialCommit(t, ctx, rpc, initialHeight)
	stopGateway := startLoopbackTestProcess(t, ctx, gateway, []string{"--http", addresses[2], "--comet-rpc", rpcURL}, syscall.SIGTERM, ready(addresses[2]))

	stack := &externalABCIStack{
		rpc: rpc, gatewayURL: gatewayURL, stopABCI: stopABCI, stopComet: stopComet, stopGateway: stopGateway,
	}
	stack.restart = func(lastHeight int64) {
		t.Helper()
		stack.stopABCI = startLoopbackTestProcess(t, ctx, abci, abciArgs, syscall.SIGTERM, ready(addresses[0]))
		stack.stopComet = startLoopbackCometProcess(t, ctx, comet, cometArgs, rpc)
		waitLoopbackCometInitialCommit(t, ctx, rpc, lastHeight)
	}
	return stack
}
