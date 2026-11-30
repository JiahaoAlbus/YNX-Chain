package bftgateway

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

func TestEVMAccountReadRejectsSnapshotHeightMismatch(t *testing.T) {
	const owner = "0x1111111111111111111111111111111111111111"
	var accountHeight = "10"
	var absenceCode uint32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/status":
			_ = json.NewEncoder(w).Encode(map[string]any{"result": map[string]any{"node_info": map[string]any{"network": "ynx_6423-1"}, "sync_info": map[string]any{"earliest_block_height": "1", "latest_block_height": "10", "earliest_block_hash": strings.Repeat("a", 64), "latest_block_hash": strings.Repeat("b", 64), "earliest_block_time": "2026-01-01T00:00:00Z", "latest_block_time": "2026-01-01T00:00:00Z"}}})
		case "/validators":
			_ = json.NewEncoder(w).Encode(map[string]any{"result": map[string]any{
				"block_height": "10", "count": "4", "total": "4", "validators": make([]struct{}, 4),
			}})
		case "/abci_query":
			if r.URL.Query().Get("height") != "10" {
				t.Errorf("account query was not pinned to committed height: %s", r.URL.RawQuery)
			}
			account, err := json.Marshal(chain.ConsensusAccount{Address: owner, Balance: 7, Nonce: 3})
			if err != nil {
				t.Fatal(err)
			}
			response := map[string]any{"height": accountHeight, "code": 0, "value": base64.StdEncoding.EncodeToString(account)}
			if absenceCode != 0 {
				response = map[string]any{"height": accountHeight, "code": absenceCode, "log": "YNX account not found"}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"result": map[string]any{"response": response}})
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	gateway, err := New(Config{CometRPCURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(gateway.Handler())
	defer server.Close()
	for _, method := range []string{"eth_getBalance", "eth_getTransactionCount"} {
		request := `{"jsonrpc":"2.0","id":1,"method":"` + method + `","params":["` + owner + `","0xa"]}`
		for _, height := range []string{"9", "11", "", "010"} {
			accountHeight = height
			assertRPCError(t, server.URL+"/evm", request, -32602)
		}
		accountHeight = "11"
		absenceCode = 1
		assertRPCError(t, server.URL+"/evm", request, -32602)
		accountHeight = "10"
		assertRPCResult(t, server.URL+"/evm", request, "0x0")
		absenceCode = 2
		assertRPCError(t, server.URL+"/evm", request, -32602)
		absenceCode = 0
		if strings.HasSuffix(method, "Balance") {
			assertRPCResult(t, server.URL+"/evm", request, "0x6124fee993bc0000")
		} else {
			assertRPCResult(t, server.URL+"/evm", request, "0x3")
		}
	}
}

func TestEVMLatestAccountReadResamplesForwardSnapshot(t *testing.T) {
	const owner = "0x1111111111111111111111111111111111111111"
	for _, tc := range []struct {
		name, method, tag, nextStatus, nextAccount, result string
		failure                                            string
		statusReads, accountReads                          int32
	}{
		{"latest-balance", "eth_getBalance", `,"latest"`, "11", "11", "0x6124fee993bc0000", "", 2, 2},
		{"default-nonce", "eth_getTransactionCount", "", "11", "11", "0x3", "", 2, 2},
		{"latest-bound-absence", "eth_getBalance", `,"latest"`, "11", "11", "0x0", "", 2, 2},
		{"explicit-height", "eth_getBalance", `,"0xa"`, "11", "11", "",
			"account snapshot height 11 differs from requested committed block 10", 1, 1},
		{"replacement-status-behind", "eth_getBalance", `,"latest"`, "10", "11", "",
			"account snapshot height 11 differs from requested committed block 10\nreplacement status height 10 is below observed account height 11", 2, 1},
		{"replacement-advances-again", "eth_getBalance", `,"latest"`, "11", "12", "",
			"account snapshot height 11 differs from requested committed block 10\naccount snapshot height 12 differs from requested committed block 11", 2, 2},
		{"initial-validator-height-mismatch", "eth_getBalance", `,"latest"`, "11", "11", "",
			"validator observation height differs from the requested height", 1, 0},
		{"replacement-validator-height-mismatch", "eth_getTransactionCount", "", "11", "11", "",
			"account snapshot height 11 differs from requested committed block 10\nvalidator observation height differs from the requested height", 2, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var statuses, accounts, validators atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var result any
				switch r.URL.Path {
				case "/status":
					height := "10"
					if statuses.Add(1) > 1 {
						height = tc.nextStatus
					}
					result = map[string]any{
						"node_info": map[string]any{"network": "ynx_6423-1"},
						"sync_info": map[string]any{"earliest_block_height": "1", "latest_block_height": height,
							"earliest_block_hash": strings.Repeat("a", 64), "latest_block_hash": strings.Repeat("b", 64),
							"earliest_block_time": "2026-01-01T00:00:00Z", "latest_block_time": "2026-01-01T00:00:00Z"},
					}
				case "/validators":
					second := validators.Add(1) > 1
					wantHeight := "10"
					if second {
						wantHeight = tc.nextStatus
					}
					height := r.URL.Query().Get("height")
					if height != wantHeight || r.URL.Query().Get("page") != "1" || r.URL.Query().Get("per_page") != "100" {
						t.Errorf("validator query did not use selected account height %s: %s", wantHeight, r.URL.RawQuery)
					}
					if tc.name == "initial-validator-height-mismatch" {
						height = "11"
					} else if second && tc.name == "replacement-validator-height-mismatch" {
						height = "12"
					}
					result = map[string]any{"block_height": height, "count": "4", "total": "4", "validators": make([]struct{}, 4)}
				case "/abci_query":
					requested, height, balance, nonce := "10", "11", int64(4), uint64(1)
					second := accounts.Add(1) > 1
					if second {
						requested, height, balance, nonce = tc.nextStatus, tc.nextAccount, 7, 3
					}
					if r.URL.Query().Get("height") != requested ||
						r.URL.Query().Get("path") != `"/accounts/`+owner+`"` {
						t.Error("account query changed the selected height or original owner")
					}
					response := map[string]any{"height": height, "code": 0}
					if second && tc.name == "latest-bound-absence" {
						response["code"], response["log"] = 1, "YNX account not found"
					} else {
						payload, err := json.Marshal(chain.ConsensusAccount{Address: owner, Balance: balance, Nonce: nonce})
						if err != nil {
							t.Error(err)
							return
						}
						response["value"] = base64.StdEncoding.EncodeToString(payload)
					}
					result = map[string]any{"response": response}
				default:
					t.Errorf("unexpected account upstream path %q", r.URL.Path)
					http.NotFound(w, r)
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"result": result})
			}))
			defer upstream.Close()

			gateway, err := New(Config{CometRPCURL: upstream.URL})
			if err != nil {
				t.Fatal(err)
			}
			server := httptest.NewServer(gateway.Handler())
			defer server.Close()
			request := `{"jsonrpc":"2.0","id":1,"method":"` + tc.method + `","params":["` + owner + `"` + tc.tag + `]}`
			if tc.failure != "" {
				rec := httptest.NewRecorder()
				gateway.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/evm", strings.NewReader(request)))
				var reply struct {
					JSONRPC string
					ID      int
					Result  json.RawMessage
					Error   *struct {
						Code    int
						Message string
					}
				}
				if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &reply) != nil ||
					reply.JSONRPC != "2.0" || reply.ID != 1 || len(reply.Result) != 0 || reply.Error == nil ||
					reply.Error.Code != -32602 || reply.Error.Message != tc.failure {
					t.Fatalf("unexpected account observation failure: HTTP %d %s", rec.Code, rec.Body)
				}
			} else {
				assertRPCResult(t, server.URL+"/evm", request, tc.result)
			}
			if statuses.Load() != tc.statusReads || validators.Load() != tc.statusReads || accounts.Load() != tc.accountReads {
				t.Fatalf("unexpected reads: status=%d validators=%d account=%d", statuses.Load(), validators.Load(), accounts.Load())
			}
		})
	}
}

func TestEVMContractReadRejectsSnapshotHeightMismatch(t *testing.T) {
	const address = "0x1111111111111111111111111111111111111111"
	height := "11"
	var validatorHeightMismatch atomic.Bool
	var downstreamReads atomic.Int64
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/status":
			_ = json.NewEncoder(w).Encode(map[string]any{"result": map[string]any{"node_info": map[string]any{"network": "ynx_6423-1"}, "sync_info": map[string]any{"earliest_block_height": "1", "latest_block_height": "10", "earliest_block_hash": strings.Repeat("a", 64), "latest_block_hash": strings.Repeat("b", 64), "earliest_block_time": "2026-01-01T00:00:00Z", "latest_block_time": "2026-01-01T00:00:00Z"}}})
		case "/validators":
			validatorHeight := "10"
			if validatorHeightMismatch.Load() {
				validatorHeight = "11"
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"result": map[string]any{
				"block_height": validatorHeight, "count": "4", "total": "4", "validators": make([]struct{}, 4),
			}})
		case "/abci_query":
			downstreamReads.Add(1)
			if r.URL.Query().Get("height") != "10" {
				t.Errorf("contract query was not pinned to committed height: %s", r.URL.RawQuery)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"result": map[string]any{"response": map[string]any{"height": height, "code": 1, "log": "IDE contract not found"}}})
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	gateway, err := New(Config{CometRPCURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(gateway.Handler())
	defer server.Close()
	code := `{"jsonrpc":"2.0","id":1,"method":"eth_getCode","params":["` + address + `","0xa"]}`
	storage := `{"jsonrpc":"2.0","id":2,"method":"eth_getStorageAt","params":["` + address + `","0x0","0xa"]}`
	call := `{"jsonrpc":"2.0","id":3,"method":"eth_call","params":[{"to":"` + address + `","data":"0x12345678"},"0xa"]}`
	estimate := `{"jsonrpc":"2.0","id":4,"method":"eth_estimateGas","params":[{"to":"` + address + `","data":"0x12345678"},"0xa"]}`
	nativeEstimate := `{"jsonrpc":"2.0","id":5,"method":"eth_estimateGas","params":[{"to":"` + address + `","value":"0xde0b6b3a7640000"},"0xa"]}`
	for _, bad := range []string{"9", "11", "", "010"} {
		height = bad
		assertRPCError(t, server.URL+"/evm", code, -32603)
		assertRPCError(t, server.URL+"/evm", storage, -32603)
		assertRPCError(t, server.URL+"/evm", call, -32603)
		assertRPCError(t, server.URL+"/evm", estimate, -32603)
		assertRPCError(t, server.URL+"/evm", nativeEstimate, -32603)
	}
	height = "10"
	assertRPCResult(t, server.URL+"/evm", code, "0x")
	assertRPCResult(t, server.URL+"/evm", storage, "0x"+strings.Repeat("0", 64))
	assertRPCError(t, server.URL+"/evm", call, -32000)
	assertRPCError(t, server.URL+"/evm", estimate, -32000)
	assertRPCResult(t, server.URL+"/evm", nativeEstimate, "0x61a8")

	t.Run("validator-height-mismatch", func(t *testing.T) {
		validatorHeightMismatch.Store(true)
		before := downstreamReads.Load()
		for _, request := range []string{code, storage, call, estimate} {
			rec := httptest.NewRecorder()
			gateway.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/evm", strings.NewReader(request)))
			var reply struct {
				Result json.RawMessage
				Error  *struct {
					Code    int
					Message string
				}
			}
			if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &reply) != nil || len(reply.Result) != 0 ||
				reply.Error == nil || reply.Error.Code != -32603 ||
				reply.Error.Message != "validator observation height differs from the requested height" {
				t.Errorf("unexpected validator observation failure: HTTP %d %s", rec.Code, rec.Body)
			}
		}
		if downstreamReads.Load() != before {
			t.Fatal("contract state was read after the validator height mismatch")
		}
	})
}

func TestEVMOriginalEstimatePinsSenderHeight(t *testing.T) {
	const from = "0x1111111111111111111111111111111111111111"
	const to = "0x2222222222222222222222222222222222222222"
	height := "11"
	var validatorsMismatch atomic.Bool
	var accountReads, contractReads atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/status":
			_ = json.NewEncoder(w).Encode(map[string]any{"result": map[string]any{"node_info": map[string]any{"network": "ynx_6423-1"}, "sync_info": map[string]any{"earliest_block_height": "1", "latest_block_height": "10", "earliest_block_hash": strings.Repeat("a", 64), "latest_block_hash": strings.Repeat("b", 64), "earliest_block_time": "2026-01-01T00:00:00Z", "latest_block_time": "2026-01-01T00:00:00Z"}}})
		case "/validators":
			if r.URL.Query().Get("height") != "10" || r.URL.Query().Get("page") != "1" || r.URL.Query().Get("per_page") != "100" {
				t.Errorf("quote validator request did not use committed height 10: %s", r.URL.RawQuery)
			}
			validatorHeight := "10"
			if validatorsMismatch.Load() {
				validatorHeight = "11"
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"result": map[string]any{
				"block_height": validatorHeight, "count": "4", "total": "4", "validators": make([]struct{}, 4),
			}})
		case "/abci_query":
			if r.URL.Query().Get("height") != "10" {
				t.Errorf("quote query was not pinned to committed height: %s", r.URL.RawQuery)
			}
			if strings.Contains(r.URL.Query().Get("path"), "/ide/contracts/") {
				contractReads.Add(1)
				_ = json.NewEncoder(w).Encode(map[string]any{"result": map[string]any{"response": map[string]any{"height": "10", "code": 1, "log": "IDE contract not found"}}})
				return
			}
			accountReads.Add(1)
			account, err := json.Marshal(chain.ConsensusAccount{Address: from, Balance: 4, Nonce: 7})
			if err != nil {
				t.Fatal(err)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"result": map[string]any{"response": map[string]any{"height": height, "code": 0, "value": base64.StdEncoding.EncodeToString(account)}}})
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	gateway, err := New(Config{CometRPCURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(gateway.Handler())
	defer server.Close()
	request := `{"jsonrpc":"2.0","id":1,"method":"eth_estimateGas","params":[{"from":"` + from + `","to":"` + to + `","value":"0xde0b6b3a7640000","nonce":"0x7"},"0xa"]}`
	for _, bad := range []string{"9", "11", "", "010"} {
		height = bad
		assertRPCError(t, server.URL+"/evm", request, -32603)
	}
	height = "10"
	assertRPCResult(t, server.URL+"/evm", request, "0x61a8")
	t.Run("validator-height-mismatch", func(t *testing.T) {
		accounts, contracts := accountReads.Load(), contractReads.Load()
		validatorsMismatch.Store(true)
		rec := httptest.NewRecorder()
		gateway.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/evm", strings.NewReader(request)))
		var reply struct {
			Result json.RawMessage
			Error  *struct {
				Code    int
				Message string
			}
		}
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &reply) != nil ||
			len(reply.Result) != 0 || reply.Error == nil || reply.Error.Code != -32603 ||
			reply.Error.Message != "validator observation height differs from the requested height" {
			t.Fatalf("estimate accepted mismatched validator height: HTTP %d %s", rec.Code, rec.Body)
		}
		if accountReads.Load() != accounts || contractReads.Load() != contracts {
			t.Fatal("estimate read account state after the validator observation failed")
		}
	})
}
