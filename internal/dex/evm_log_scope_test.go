package dex

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestFetchedLogsMustMatchRequestedRangeAndContracts(t *testing.T) {
	contract := "0x00000000000000000000000000000000000000ab"
	other := "0x00000000000000000000000000000000000000cd"
	valid := evmLog{Address: contract, BlockNumber: "0xb", BlockHash: "0x" + strings.Repeat("1", 64), TxHash: "0x" + strings.Repeat("2", 64), LogIndex: "0x1"}
	if err := validateFetchedLogs([]evmLog{valid}, 10, 12, []string{strings.ToUpper(contract[:2]) + strings.ToUpper(contract[2:])}); err == nil {
		t.Fatal("invalid 0X prefix accepted")
	}
	if err := validateFetchedLogs([]evmLog{valid}, 10, 12, []string{contract, other}); err != nil {
		t.Fatal(err)
	}
	for name, mutate := range map[string]func(*evmLog){
		"below":       func(l *evmLog) { l.BlockNumber = "0x9" },
		"above":       func(l *evmLog) { l.BlockNumber = "0xd" },
		"unrequested": func(l *evmLog) { l.Address = other },
		"removed":     func(l *evmLog) { l.Removed = true },
		"bad hash":    func(l *evmLog) { l.BlockHash = "bad" },
	} {
		t.Run(name, func(t *testing.T) {
			value := valid
			mutate(&value)
			if err := validateFetchedLogs([]evmLog{value}, 10, 12, contract); err == nil {
				t.Fatal("accepted log outside request")
			}
		})
	}
}

func TestFailedPollDoesNotRetainSpeculativePool(t *testing.T) {
	factory := "0x00000000000000000000000000000000000000f1"
	pool := "0x0000000000000000000000000000000000000011"
	token0 := "0x0000000000000000000000000000000000000001"
	token1 := "0x0000000000000000000000000000000000000002"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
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
		case "eth_chainId":
			result = "0x1917"
		case "eth_blockNumber":
			result = "0x14"
		case "eth_getBlockByNumber":
			result = evmBlock{Number: "0xa", Hash: fmt.Sprintf("0x%064x", 10), Timestamp: "0x1"}
		case "eth_getLogs":
			var filter map[string]json.RawMessage
			_ = json.Unmarshal(call.Params[0], &filter)
			var address string
			if json.Unmarshal(filter["address"], &address) != nil {
				_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": call.ID, "error": map[string]any{"code": -32000, "message": "fixture failure"}})
				return
			}
			result = []evmLog{{Address: factory, Topics: []string{eventTopics["pool-created"], abiAddress(token0), abiAddress(token1)}, Data: "0x" + abiWordAddress(pool) + abiUint(1), BlockNumber: "0xa", BlockHash: fmt.Sprintf("0x%064x", 10), TxHash: fmt.Sprintf("0x%064x", 91), LogIndex: "0x0"}}
		default:
			t.Error(errors.New("unexpected fixture RPC"))
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": call.ID, "result": result})
	}))
	defer server.Close()
	dir := t.TempDir()
	store, err := OpenStore(filepath.Join(dir, "state.json"), testSecret)
	if err != nil {
		t.Fatal(err)
	}
	poller, err := NewEVMPoller(store, EVMPollerConfig{RPCURL: server.URL, Client: server.Client(), Factory: factory, StartBlock: 10, Confirmations: 2, BlockRange: 9, CursorPath: filepath.Join(dir, "cursor.json"), CursorSecret: testSecret})
	if err != nil {
		t.Fatal(err)
	}
	if advanced, err := poller.PollOnce(context.Background()); err == nil || advanced {
		t.Fatal("failed pool read advanced cursor")
	}
	if poller.cursor.NextBlock != 10 || len(poller.cursor.Pools) != 0 || len(store.Events()) != 0 {
		t.Fatal("failed poll retained speculative state")
	}
}

func TestBlockObservationBindsLogHashAndRPCID(t *testing.T) {
	for _, tc := range []struct {
		name      string
		id        any
		hash      string
		number    string
		timestamp string
		wantError bool
	}{
		{"matched", "ynx-dex", "0x" + strings.Repeat("1", 64), "0x1", "0x1", false},
		{"changed hash", "ynx-dex", "0x" + strings.Repeat("2", 64), "0x1", "0x1", true},
		{"wrong id", "other", "0x" + strings.Repeat("1", 64), "0x1", "0x1", true},
		{"non-string id", []string{"ynx-dex"}, "0x" + strings.Repeat("1", 64), "0x1", "0x1", true},
		{"wrong height", "ynx-dex", "0x" + strings.Repeat("1", 64), "0x2", "0x1", true},
		{"missing height", "ynx-dex", "0x" + strings.Repeat("1", 64), "", "0x1", true},
		{"timestamp overflow", "ynx-dex", "0x" + strings.Repeat("1", 64), "0x1", "0x8000000000000000", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": tc.id, "result": evmBlock{Number: tc.number, Hash: tc.hash, Timestamp: tc.timestamp}})
			}))
			defer server.Close()
			poller := &EVMPoller{cfg: EVMPollerConfig{RPCURL: server.URL, Client: server.Client()}}
			_, err := poller.blockTime(context.Background(), 1, "0x"+strings.Repeat("1", 64))
			if (err != nil) != tc.wantError {
				t.Fatalf("unexpected error: %v", err)
			}
		})
	}
}

func TestCanonicalABIAddressWords(t *testing.T) {
	address := "0x" + strings.Repeat("a", 40)
	canonical := strings.Repeat("0", 24) + address[2:]
	for _, tc := range []struct {
		name, input, want string
	}{
		{"canonical", "0x" + canonical, address},
		{"nonzero padding", "0x" + "1" + canonical[1:], ""},
		{"nonhex", "0x" + canonical[:63] + "z", ""},
		{"missing prefix", canonical, ""},
		{"short", "0x" + canonical[1:], ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := topicAddress(tc.input); got != tc.want {
				t.Fatalf("got %q, want %q", got, tc.want)
			}
		})
	}
	if got := wordAddress("1" + canonical[1:]); got != "" {
		t.Fatalf("accepted noncanonical data word: %q", got)
	}
}

func TestLPTransferRejectsNoncanonicalAddress(t *testing.T) {
	poller := &EVMPoller{}
	log := evmLog{Topics: []string{eventTopics["transfer"], "0x" + "1" + strings.Repeat("0", 63), "0x" + strings.Repeat("0", 64)}, Data: "0x" + strings.Repeat("0", 64)}
	if _, err := poller.decodePoolLogs(context.Background(), []evmLog{log}); err == nil {
		t.Fatal("accepted LP transfer with noncanonical address")
	}
}

func TestLPTransferValidationRequiresOriginalEndpointsAndUnsignedAmount(t *testing.T) {
	event := fixture(1, "lp-transfer")
	event.Account = "0x" + strings.Repeat("0", 40)
	event.ToAccount = "0x" + strings.Repeat("1", 40)
	event.LPAmount = "5"
	if err := event.Validate(); err != nil {
		t.Fatal(err)
	}
	badRecipient := event
	badRecipient.ToAccount = ""
	if err := badRecipient.Validate(); err == nil {
		t.Fatal("accepted missing recipient")
	}
	negative := event
	negative.LPAmount = "-5"
	if err := negative.Validate(); err == nil {
		t.Fatal("accepted negative transfer")
	}
}
