package dex

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
)

func TestEVMFeeFromOriginalStaticPoolMetadata(t *testing.T) {
	for _, tc := range []struct {
		name       string
		fee        uint64
		protection string
		bad        string
		wantErr    bool
	}{
		{name: "zero", fee: 0}, {name: "seven", fee: 7}, {name: "hundred", fee: 100},
		{name: "dynamic protection", protection: "0x0000000000000000000000000000000000000099", wantErr: true},
		{name: "out of range", fee: 101, wantErr: true}, {name: "malformed ABI", bad: "0x00", wantErr: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pool := "0x0000000000000000000000000000000000000011"
			token0 := "0x0000000000000000000000000000000000000001"
			token1 := "0x0000000000000000000000000000000000000002"
			actor := "0x00000000000000000000000000000000000000a1"
			hash := fmt.Sprintf("0x%064x", 10)
			rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var call struct {
					Method string            `json:"method"`
					Params []json.RawMessage `json:"params"`
					ID     any               `json:"id"`
				}
				if err := json.NewDecoder(r.Body).Decode(&call); err != nil {
					t.Error(err)
					return
				}
				var result any
				switch call.Method {
				case "eth_getBlockByNumber":
					result = evmBlock{Number: "0xa", Hash: hash, Timestamp: "0x64"}
				case "eth_call":
					var args map[string]string
					_ = json.Unmarshal(call.Params[0], &args)
					switch args["data"] {
					case lpProtectionSelector:
						if tc.protection != "" {
							result = "0x" + abiWordAddress(tc.protection)
						} else {
							result = "0x" + abiUint(0)
						}
					case baseSwapFeeSelector:
						if tc.bad != "" {
							result = tc.bad
						} else {
							result = "0x" + abiUint(tc.fee)
						}
					default:
						result = "0x" + abiUint(10) + abiUint(20) + abiUint(100)
					}
				default:
					t.Errorf("unexpected method %s", call.Method)
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": call.ID, "result": result})
			}))
			defer rpc.Close()
			poller := &EVMPoller{cfg: EVMPollerConfig{RPCURL: rpc.URL, Client: rpc.Client()}, cursor: pollCursor{Pools: []poolIdentity{{Address: pool, Token0: token0, Token1: token1}}}}
			base := evmLog{Address: pool, BlockNumber: "0xa", BlockHash: hash, TxHash: fmt.Sprintf("0x%064x", 20)}
			syncLog := base
			syncLog.Topics = []string{eventTopics["sync"]}
			syncLog.Data = "0x" + abiUint(100000) + abiUint(200000)
			syncLog.LogIndex = "0x0"
			swap := base
			swap.Topics = []string{eventTopics["swap"], abiAddress(actor), abiAddress(token0), abiAddress(actor)}
			swap.Data = "0x" + abiUint(10000) + abiUint(9000)
			swap.LogIndex = "0x1"
			events, err := poller.decodePoolLogs(context.Background(), []evmLog{syncLog, swap})
			if tc.wantErr {
				if err == nil {
					t.Fatal("unsupported fee evidence accepted")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if len(events) != 2 || events[1].FeeBps != uint16(tc.fee) || events[1].Fee0 != fmt.Sprint(tc.fee) {
				t.Fatalf("wrong fee: %#v", events)
			}
			store, err := OpenStore(filepath.Join(t.TempDir(), "state.json"), testSecret)
			if err != nil {
				t.Fatal(err)
			}
			if _, err = store.AppendBatch(events); err != nil {
				t.Fatal(err)
			}
			if pools := store.Pools(); len(pools) != 1 || pools[0].FeeBps != uint16(tc.fee) {
				t.Fatalf("wrong displayed fee: %#v", pools)
			}
		})
	}
}
