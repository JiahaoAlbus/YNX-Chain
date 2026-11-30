package bftgateway

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync/atomic"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	abci "github.com/cometbft/cometbft/abci/types"
	"github.com/decred/dcrd/dcrec/secp256k1/v4"
)

func TestOriginalNativeEthereumEstimateWei(t *testing.T) {
	from, err := consensus.NativeAddress(secp256k1.PrivKeyFromBytes(append(make([]byte, 31), 71)).PubKey().SerializeCompressed())
	if err != nil {
		t.Fatal(err)
	}
	to := "0x3535353535353535353535353535353535353535"
	d := chain.NewDevnet(chain.DefaultNetworkConfig("testnet"))
	if _, err := d.Faucet(from, 4); err != nil {
		t.Fatal(err)
	}
	d.ProduceBlock()
	migration, err := d.ExportConsensusMigrationState()
	if err != nil {
		t.Fatal(err)
	}
	app, err := consensus.NewApplication(migration)
	if err != nil {
		t.Fatal(err)
	}
	fixture := newABCICometFixture(t, app, int64(migration.Height))
	committedHeight := strconv.FormatUint(migration.Height, 10)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/validators" {
			fixture.ServeHTTP(w, r)
			return
		}
		if r.URL.Query().Get("height") != committedHeight {
			t.Errorf("quote requested validators outside height %s: %s", committedHeight, r.URL.RawQuery)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"result": map[string]any{
			"block_height": committedHeight, "count": "4", "total": "4", "validators": make([]struct{}, 4),
		}})
	}))
	defer upstream.Close()
	gateway, err := New(Config{CometRPCURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(gateway.Handler())
	defer server.Close()
	call := func(fields string) string {
		return `{"jsonrpc":"2.0","id":1,"method":"eth_estimateGas","params":[{"from":"` + from + `","to":"` + to + `",` + fields + `}]}`
	}
	assertRPCResult(t, server.URL+"/evm", call(`"value":"0x1bc16d674ec80000"`), "0x61a8")
	assertRPCResult(t, server.URL+"/evm", call(`"value":"0x1bc16d674ec80000","gas":"0x7530","gasPrice":"0x246139ca8000"`), "0x61a8")
	assertRPCError(t, server.URL+"/evm", call(`"value":"0x1"`), -32000)
	assertRPCError(t, server.URL+"/evm", call(`"value":"0x1bc16d674ec80000","gas":"0x5208"`), -32004)
	assertRPCError(t, server.URL+"/evm", call(`"value":"0x29a2241af62c0000","gas":"0x7530"`), -32000)
	assertRPCError(t, server.URL+"/evm", call(`"value":"0x1bc16d674ec80000","maxFeePerGas":"0x2"`), -32004)
}

func TestOriginalNativeEthereumEstimateRefreshesCommittedQuote(t *testing.T) {
	const from = "0x1111111111111111111111111111111111111111"
	const to = "0x2222222222222222222222222222222222222222"
	d := chain.NewDevnet(chain.DefaultNetworkConfig("testnet"))
	if _, err := d.Faucet(from, 4); err != nil {
		t.Fatal(err)
	}
	d.ProduceBlock()
	migration, err := d.ExportConsensusMigrationState()
	if err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		name, advancePath, tag                 string
		advances, statuses, toReads, fromReads int32
		wantError                              bool
	}{
		{"recipient-advance", "/ide/contracts/" + to, "", 1, 2, 2, 1, false},
		{"sender-advance", "/accounts/" + from, `,"latest"`, 1, 2, 2, 2, false},
		{"second-advance-refused", "/accounts/" + from, `,"latest"`, 2, 2, 2, 2, true},
		{"explicit-height-refused", "/accounts/" + from, `,"` + hexEVMQuantity(migration.Height) + `"`, 1, 1, 1, 1, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			app, err := consensus.NewApplication(migration)
			if err != nil {
				t.Fatal(err)
			}
			fixture := newABCICometFixture(t, app, int64(migration.Height))
			var statuses, toReads, fromReads, advances atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				fixture.mu.Lock()
				height := fixture.height
				fixture.mu.Unlock()
				switch r.URL.Path {
				case "/status":
					statuses.Add(1)
				case "/validators", "/abci_query":
					if r.URL.Query().Get("height") != strconv.FormatInt(height, 10) {
						t.Errorf("quote read outside selected height %d: %s", height, r.URL.RawQuery)
					}
				default:
					t.Errorf("unexpected quote RPC %s", r.URL.Path)
					http.NotFound(w, r)
					return
				}
				if r.URL.Path == "/abci_query" {
					path, _ := strconv.Unquote(r.URL.Query().Get("path"))
					switch path {
					case "/ide/contracts/" + to:
						toReads.Add(1)
					case "/accounts/" + from:
						fromReads.Add(1)
					default:
						t.Errorf("unexpected quote query %s", path)
					}
					if path == tc.advancePath && advances.Load() < tc.advances {
						next := height + 1
						blockTime := time.Date(2026, 7, 12, 10, 0, 0, 0, time.UTC).Add(time.Duration(next) * time.Second)
						if _, err := app.FinalizeBlock(r.Context(), &abci.RequestFinalizeBlock{Height: next, Time: blockTime}); err != nil {
							t.Error(err)
							http.Error(w, "test FinalizeBlock failed", http.StatusInternalServerError)
							return
						}
						if _, err := app.Commit(r.Context(), &abci.RequestCommit{}); err != nil {
							t.Error(err)
							http.Error(w, "test Commit failed", http.StatusInternalServerError)
							return
						}
						fixture.mu.Lock()
						fixture.height = next
						fixture.mu.Unlock()
						advances.Add(1)
					}
				}
				fixture.ServeHTTP(w, r)
			}))
			defer upstream.Close()
			gateway, err := New(Config{CometRPCURL: upstream.URL})
			if err != nil {
				t.Fatal(err)
			}
			server := httptest.NewServer(gateway.Handler())
			defer server.Close()
			request := `{"jsonrpc":"2.0","id":1,"method":"eth_estimateGas","params":[{"from":"` + from + `","to":"` + to + `","value":"0xde0b6b3a7640000"}` + tc.tag + `]}`
			if tc.wantError {
				assertRPCError(t, server.URL+"/evm", request, -32603)
			} else {
				assertRPCResult(t, server.URL+"/evm", request, "0x61a8")
			}
			if statuses.Load() != tc.statuses || toReads.Load() != tc.toReads || fromReads.Load() != tc.fromReads || advances.Load() != tc.advances {
				t.Fatalf("quote observations = status %d, recipient %d, sender %d, commits %d; want %d, %d, %d, %d",
					statuses.Load(), toReads.Load(), fromReads.Load(), advances.Load(), tc.statuses, tc.toReads, tc.fromReads, tc.advances)
			}
		})
	}
}
