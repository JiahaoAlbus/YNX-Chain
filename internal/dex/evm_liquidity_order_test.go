package dex

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestEVMOrderedLiquidityOriginals(t *testing.T) {
	pool := "0x0000000000000000000000000000000000000011"
	account := "0x00000000000000000000000000000000000000a1"
	zero := "0x0000000000000000000000000000000000000000"
	locked := "0x0000000000000000000000000000000000000001"
	blockHash, txHash := fmt.Sprintf("0x%064x", 10), fmt.Sprintf("0x%064x", 20)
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
			result = evmBlock{Number: "0xa", Hash: blockHash, Timestamp: "0x64"}
		case "eth_call":
			var args map[string]string
			_ = json.Unmarshal(call.Params[0], &args)
			switch args["data"] {
			case lpProtectionSelector:
				result = "0x" + abiUint(0)
			case baseSwapFeeSelector:
				result = "0x" + abiUint(30)
			default:
				result = "0x" + abiUint(10) + abiUint(20) + abiUint(100)
			}
		default:
			t.Errorf("unexpected method %s", call.Method)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": call.ID, "result": result})
	}))
	defer rpc.Close()
	poller := &EVMPoller{cfg: EVMPollerConfig{RPCURL: rpc.URL, Client: rpc.Client()}, cursor: pollCursor{Pools: []poolIdentity{{Address: pool, Token0: locked, Token1: "0x0000000000000000000000000000000000000002"}}}}
	log := func(index int, topic string, topics []string, data string) evmLog {
		return evmLog{Address: pool, Topics: append([]string{eventTopics[topic]}, topics...), Data: "0x" + data, BlockNumber: "0xa", BlockHash: blockHash, TxHash: txHash, LogIndex: fmt.Sprintf("0x%x", index)}
	}
	transfer := func(i int, from, to string, amount uint64) evmLog {
		return log(i, "transfer", []string{abiAddress(from), abiAddress(to)}, abiUint(amount))
	}
	sync := func(i int) evmLog { return log(i, "sync", nil, abiUint(1000)+abiUint(2000)) }
	mint := func(i int) evmLog {
		return log(i, "mint", []string{abiAddress(account), abiAddress(account)}, abiUint(100)+abiUint(200))
	}
	burn := func(i int) evmLog {
		return log(i, "burn", []string{abiAddress(account), abiAddress(account)}, abiUint(100)+abiUint(200))
	}
	logs := []evmLog{transfer(0, zero, locked, 1000), transfer(1, zero, account, 500), sync(2), mint(3), transfer(4, zero, account, 900), sync(5), mint(6), transfer(7, pool, zero, 70), sync(8), burn(9), transfer(10, pool, zero, 80), sync(11), burn(12)}
	events, err := poller.decodePoolLogs(context.Background(), logs)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, event := range events {
		if event.Type == "liquidity-add" || event.Type == "liquidity-remove" {
			got = append(got, event.LPAmount)
		}
	}
	if strings.Join(got, ",") != "500,900,70,80" {
		t.Fatalf("wrong LP associations: %v", got)
	}
	standalone, err := poller.decodePoolLogs(context.Background(), []evmLog{sync(0), transfer(1, account, locked, 5)})
	if err != nil {
		t.Fatal(err)
	}
	if standalone[1].Reserve0 != "" || standalone[1].Reserve1 != "" {
		t.Fatalf("transfer fabricated reserves: %#v", standalone[1])
	}
	store, err := OpenStore(filepath.Join(t.TempDir(), "state.json"), testSecret)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.AppendBatch(standalone); err != nil {
		t.Fatal(err)
	}
	if pools := store.Pools(); len(pools) != 1 || pools[0].Reserve0 != "1000" || pools[0].Reserve1 != "2000" {
		t.Fatalf("transfer reset original reserves: %#v", pools)
	}
	for _, tc := range []struct {
		name string
		logs []evmLog
	}{
		{"missing issuance", []evmLog{sync(0), mint(1)}},
		{"wrong issuance recipient", []evmLog{transfer(0, zero, locked, 50), sync(1), mint(2)}},
		{"missing burn", []evmLog{sync(0), burn(1)}},
		{"burn from wrong account", []evmLog{transfer(0, account, zero, 50), sync(1), burn(2)}},
		{"reuse issuance", []evmLog{transfer(0, zero, account, 50), sync(1), mint(2), sync(3), mint(4)}},
		{"reuse sync", []evmLog{transfer(0, zero, account, 50), sync(1), mint(2), transfer(3, zero, account, 70), mint(4)}},
		{"intervening pool log", []evmLog{sync(0), transfer(1, zero, account, 50), mint(2)}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := poller.decodePoolLogs(context.Background(), tc.logs); err == nil {
				t.Fatal("incomplete or mismatched original accepted")
			}
		})
	}
}
