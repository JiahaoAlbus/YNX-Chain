package bftgateway

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	abci "github.com/cometbft/cometbft/abci/types"
	cmtjson "github.com/cometbft/cometbft/libs/json"
	cryptoproto "github.com/cometbft/cometbft/proto/tendermint/crypto"
	coretypes "github.com/cometbft/cometbft/rpc/core/types"
)

func TestWalletCommittedAccountObservation(t *testing.T) {
	const owner = "0x1111111111111111111111111111111111111111"
	const timestamp = "2026-01-01T00:00:00Z"
	identity := consensus.PQWalletIdentityView{
		Version: consensus.PQWalletIdentityVersion, Source: "configured-abci-bootstrap", RecordsView: "committed", HashAlgorithm: "sha256",
		NativeChainID: 6423, CometChainID: "ynx_6423-1",
		NativeGenesisHash: strings.Repeat("01", 32), CometGenesisSHA256: strings.Repeat("02", 32), MigrationStateHash: strings.Repeat("03", 32),
		MigrationHeight: 1, InitialHeight: 2, CurrentStateHeight: 5, CurrentStateAppHash: strings.Repeat("04", 32),
	}
	balance, nonce := int64(9007199254740993), uint64(9007199254740995)
	view := consensus.PQWalletNativeAccountView{Identity: identity, Owner: owner, Balance: &balance, Nonce: &nonce}

	for _, tc := range []struct {
		name, pin, key string
		height         int64
		validators     int
		want, queries  int
	}{
		{"exact-snapshot", identity.NativeGenesisHash, owner, 5, 4, 200, 1},
		{"bound-absence", identity.NativeGenesisHash, owner, 5, 4, 200, 1},
		{"unexpected-proof", identity.NativeGenesisHash, owner, 5, 4, 502, 1},
		{"unbound-absence", identity.NativeGenesisHash, owner, 5, 4, 502, 1},
		{"absence-at-other-height", identity.NativeGenesisHash, owner, 6, 4, 502, 1},
		{"absence-with-values", identity.NativeGenesisHash, owner, 5, 4, 502, 1},
		{"absence-with-success-code", identity.NativeGenesisHash, owner, 5, 4, 502, 1},
		{"absent-pin", "", owner, 5, 4, 400, 0},
		{"one-validator", identity.NativeGenesisHash, owner, 5, 1, 502, 0},
		{"height-changed", identity.NativeGenesisHash, owner, 6, 4, 502, 1},
		{"wrong-genesis", strings.Repeat("05", 32), owner, 5, 4, 502, 1},
		{"noncanonical-pin", " " + identity.NativeGenesisHash, owner, 5, 4, 400, 0},
		{"wrong-owner-key-from-node", identity.NativeGenesisHash, "other", 5, 4, 502, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var queries atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var result any
				switch r.URL.Path {
				case "/status":
					result = map[string]any{"node_info": map[string]any{"network": identity.CometChainID},
						"sync_info": map[string]any{"earliest_block_height": "2", "latest_block_height": "5",
							"earliest_block_hash": strings.Repeat("a", 64), "latest_block_hash": strings.Repeat("b", 64),
							"earliest_block_time": timestamp, "latest_block_time": timestamp, "catching_up": false}}
				case "/validators":
					if r.URL.Query().Get("height") != "5" {
						t.Error("validator observation did not use the current height")
					}
					count := strconv.Itoa(tc.validators)
					result = map[string]any{"block_height": "5", "validators": make([]struct{}, tc.validators), "count": count, "total": count}
				case "/abci_query":
					queries.Add(1)
					if r.URL.Query().Get("height") != "5" ||
						r.URL.Query().Get("path") != strconv.Quote(consensus.PQWalletNativeAccountPath+owner) {
						t.Error("account query did not use the current height and requested owner")
					}
					account := view
					code, log := uint32(0), ""
					switch tc.name {
					case "bound-absence", "absence-at-other-height", "absence-with-values", "unbound-absence":
						code, log = consensus.PQWalletNativeAccountAbsentCode, consensus.PQWalletNativeAccountAbsentLog
						account.Absent = true
					case "absence-with-success-code":
						account.Absent = true
					}
					if account.Absent && tc.name != "absence-with-values" {
						account.Balance, account.Nonce = nil, nil
					}
					raw, err := json.Marshal(account)
					if err != nil {
						t.Error(err)
						return
					}
					query := abci.ResponseQuery{Height: tc.height, Code: code, Log: log}
					if tc.name != "unbound-absence" {
						query.Key, query.Value = []byte(tc.key), raw
					}
					if tc.name == "unexpected-proof" {
						query.ProofOps = &cryptoproto.ProofOps{}
					}
					wire, err := cmtjson.Marshal(&coretypes.ResultABCIQuery{Response: query})
					if err != nil {
						t.Error(err)
						return
					}
					result = json.RawMessage(wire)
				default:
					t.Errorf("unexpected Comet route %q", r.URL.Path)
					http.NotFound(w, r)
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": -1, "result": result})
			}))
			defer upstream.Close()
			gateway, err := New(Config{CometRPCURL: upstream.URL})
			if err != nil {
				t.Fatal(err)
			}
			pins := url.Values{
				"nativeGenesisHash": {tc.pin}, "migrationStateHash": {identity.MigrationStateHash}, "cometGenesisSHA256": {identity.CometGenesisSHA256},
			}
			response := httptest.NewRecorder()
			gateway.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/accounts/"+owner+"/committed-observation?"+pins.Encode(), nil))
			if response.Code != tc.want || int(queries.Load()) != tc.queries || response.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("unexpected HTTP %d after %d account reads: %s", response.Code, queries.Load(), response.Body)
			}
			if tc.want != 200 {
				if tc.name == "unexpected-proof" && !strings.Contains(response.Body.String(), "unexpected identity ABCI proof") {
					t.Fatalf("unexpected rejection for an unrequested proof: %s", response.Body)
				}
				if strings.Contains(response.Body.String(), `"balance"`) || strings.Contains(response.Body.String(), `"nonce"`) {
					t.Fatalf("failed observation returned account values: %s", response.Body)
				}
				return
			}
			var received consensus.PQWalletNativeAccountView
			if err := json.Unmarshal(response.Body.Bytes(), &received); err != nil || received.Identity != identity || received.Owner != owner {
				t.Fatalf("unexpected account observation: %s (%v)", response.Body, err)
			}
			if tc.name == "bound-absence" {
				if !received.Absent || received.Balance != nil || received.Nonce != nil {
					t.Fatalf("bound absence returned account values: %s", response.Body)
				}
			} else if received.Absent || received.Balance == nil || *received.Balance != balance || received.Nonce == nil || *received.Nonce != nonce {
				t.Fatalf("unexpected positive account values: %s", response.Body)
			}
		})
	}
	for _, tc := range []struct {
		name         string
		secondHeight int64
		validators   int
		success      bool
		retryFailure string
		wantCalls    []string
	}{
		{"refresh-after-commit", 6, 4, true, "", []string{"/status", "/validators:5", "/abci_query:5", "/status", "/validators:6", "/abci_query:6"}},
		{"refresh-stops-after-one-retry", 6, 4, false, "committed account snapshot advanced to height 7 during the read",
			[]string{"/status", "/validators:5", "/abci_query:5", "/status", "/validators:6", "/abci_query:6"}},
		{"refresh-rechecks-validator-count", 6, 1, false, "expected 4 CometBFT validators, got 1",
			[]string{"/status", "/validators:5", "/abci_query:5", "/status", "/validators:6"}},
		{"refresh-rejects-older-status", 5, 4, false, "configured Comet status has no current synchronized YNX height",
			[]string{"/status", "/validators:5", "/abci_query:5", "/status"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var mu sync.Mutex
			var calls []string
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				mu.Lock()
				defer mu.Unlock()
				requested := r.URL.Query().Get("height")
				call := r.URL.Path
				if requested != "" {
					call += ":" + requested
				}
				calls = append(calls, call)
				refresh := len(calls) >= 4
				height, validators := int64(5), 4
				if refresh {
					height, validators = tc.secondHeight, tc.validators
				}
				heightText := strconv.FormatInt(height, 10)
				var result any
				switch r.URL.Path {
				case "/status":
					result = map[string]any{
						"node_info": map[string]any{"network": identity.CometChainID},
						"sync_info": map[string]any{"latest_block_height": heightText, "catching_up": false},
					}
				case "/validators":
					count := strconv.Itoa(validators)
					result = map[string]any{"block_height": heightText, "validators": make([]struct{}, validators), "count": count, "total": count}
				case "/abci_query":
					if r.URL.Query().Get("path") != strconv.Quote(consensus.PQWalletNativeAccountPath+owner) {
						t.Error("account query did not preserve the requested owner")
					}
					query := abci.ResponseQuery{
						Height: height + 1,
						Code:   consensus.PQWalletNativeAccountCurrentOnlyCode,
						Log:    consensus.PQWalletNativeAccountCurrentOnlyLog,
					}
					if refresh && tc.success {
						account := view
						account.Identity.CurrentStateHeight = height
						account.Identity.CurrentStateAppHash = strings.Repeat("06", 32)
						payload, err := json.Marshal(account)
						if err != nil {
							t.Error(err)
							return
						}
						query = abci.ResponseQuery{Height: height, Key: []byte(owner), Value: payload}
					}
					wire, err := cmtjson.Marshal(&coretypes.ResultABCIQuery{Response: query})
					if err != nil {
						t.Error(err)
						return
					}
					result = json.RawMessage(wire)
				default:
					t.Errorf("unexpected Comet route %q", r.URL.Path)
					http.NotFound(w, r)
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": -1, "result": result})
			}))
			defer upstream.Close()

			gateway, err := New(Config{CometRPCURL: upstream.URL})
			if err != nil {
				t.Fatal(err)
			}
			pins := url.Values{
				"nativeGenesisHash": {identity.NativeGenesisHash}, "migrationStateHash": {identity.MigrationStateHash}, "cometGenesisSHA256": {identity.CometGenesisSHA256},
			}
			response := httptest.NewRecorder()
			gateway.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/accounts/"+owner+"/committed-observation?"+pins.Encode(), nil))
			mu.Lock()
			gotCalls := slices.Clone(calls)
			mu.Unlock()
			if !slices.Equal(gotCalls, tc.wantCalls) {
				t.Fatalf("unexpected call sequence: %v, HTTP %d: %s", gotCalls, response.Code, response.Body)
			}
			if !tc.success {
				var failure map[string]string
				if response.Code != http.StatusBadGateway || json.Unmarshal(response.Body.Bytes(), &failure) != nil || len(failure) != 1 ||
					failure["error"] != "committed account snapshot advanced to height 6 during the read\n"+tc.retryFailure {
					t.Fatalf("unexpected response when the refreshed read could not be bound: HTTP %d %s", response.Code, response.Body)
				}
				return
			}
			var received consensus.PQWalletNativeAccountView
			if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &received) != nil ||
				received.Identity.CurrentStateHeight != tc.secondHeight || received.Identity.CurrentStateAppHash != strings.Repeat("06", 32) ||
				received.Owner != owner || received.Absent || received.Balance == nil || *received.Balance != balance ||
				received.Nonce == nil || *received.Nonce != nonce {
				t.Fatalf("unexpected refreshed account observation: HTTP %d %s", response.Code, response.Body)
			}
		})
	}
}
