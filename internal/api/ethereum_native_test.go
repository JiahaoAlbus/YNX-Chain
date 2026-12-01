package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ethnative"
	"github.com/JiahaoAlbus/YNX-Chain/internal/mutationfreeze"
)

type rpcEthereumFixture struct {
	Name, Raw, Hash, Sender string
	Valid                   bool
}

func loadRPCVectors(t *testing.T) []rpcEthereumFixture {
	t.Helper()
	data, err := os.ReadFile("../../testdata/ethereum-native/vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct{ Vectors []rpcEthereumFixture }
	if err = json.Unmarshal(data, &fixture); err != nil {
		t.Fatal(err)
	}
	return fixture.Vectors
}

func TestEthereumNativeRPCFeeLifecycle(t *testing.T) {
	vectors := loadRPCVectors(t)
	v := vectors[0]
	d, createErr := chain.NewPersistentDevnet(chain.DefaultNetworkConfig("testnet"), t.TempDir())
	if createErr != nil {
		t.Fatal(createErr)
	}
	_, _ = d.Faucet(v.Sender, 100)
	d.ProduceBlock()
	s := newServerWithConfig(d, ServerConfig{})
	old, err := s.evmResult("eth_getBalance", []any{v.Sender, "latest"})
	if err != nil || old != "0x64" {
		t.Fatal("disabled mode changed legacy balance")
	}
	_ = d.SetEthereumNativeTransfers(true)
	server := httptest.NewServer(NewServer(d))
	defer server.Close()
	assertRPCResultValue(t, server.URL, "eth_chainId", nil, "0x1917")
	assertRPCResultValue(t, server.URL, "eth_gasPrice", nil, ethnative.Quantity(big.NewInt(ethnative.GasPriceWei)))
	assertRPCResultValue(t, server.URL, "eth_getBalance", []any{v.Sender, "latest"}, ethnative.Quantity(ethnative.Wei(100)))
	assertRPCResultValue(t, server.URL, "eth_getCode", []any{v.Sender, "latest"}, "0x")
	to := "0x3535353535353535353535353535353535353535"
	call := map[string]any{"from": v.Sender, "to": to, "value": ethnative.Quantity(ethnative.Wei(2))}
	assertRPCResultValue(t, server.URL, "eth_estimateGas", []any{call}, hexQuantity(ethnative.TransferGas))
	var before map[string]any
	doRPC(t, server.URL, "eth_getBlockByNumber", []any{"latest", false}, &before)
	if _, exists := before["result"].(map[string]any)["baseFeePerGas"]; exists {
		t.Fatal("legacy adapter advertised EIP-1559")
	}
	assertRPCResultValue(t, server.URL, "eth_sendRawTransaction", []any{v.Raw}, v.Hash)
	assertRPCResultValue(t, server.URL, "eth_getTransactionReceipt", []any{v.Hash}, nil)
	assertRPCResultValue(t, server.URL, "eth_getTransactionCount", []any{v.Sender, "pending"}, "0x1")
	assertRPCResultValue(t, server.URL, "eth_getBalance", []any{v.Sender, "pending"}, ethnative.Quantity(ethnative.Wei(97)))
	d.ProduceBlock()
	var receipt, transaction map[string]any
	doRPC(t, server.URL, "eth_getTransactionReceipt", []any{v.Hash}, &receipt)
	doRPC(t, server.URL, "eth_getTransactionByHash", []any{v.Hash}, &transaction)
	r := receipt["result"].(map[string]any)
	tx := transaction["result"].(map[string]any)
	gas, _ := ethnative.ParseQuantity(r["gasUsed"].(string))
	price, _ := ethnative.ParseQuantity(r["effectiveGasPrice"].(string))
	if new(big.Int).Mul(gas, price).Cmp(ethnative.Wei(1)) != 0 || tx["nonce"] != "0x0" || tx["value"] != ethnative.Quantity(ethnative.Wei(2)) || tx["gasPrice"] != r["effectiveGasPrice"] || len(r["logs"].([]any)) != 1 {
		t.Fatalf("fee/nonce/value mismatch: tx=%v receipt=%v", tx, r)
	}
	assertRPCResultValue(t, server.URL, "eth_sendRawTransaction", []any{v.Raw}, v.Hash)
	assertRPCResultValue(t, server.URL, "eth_getBalance", []any{v.Sender, "pending"}, ethnative.Quantity(ethnative.Wei(97)))
	assertRPCResultValue(t, server.URL, "eth_sendRawTransaction", []any{vectors[1].Raw}, vectors[1].Hash)
	assertRPCResultValue(t, server.URL, "eth_getBalance", []any{v.Sender, "pending"}, ethnative.Quantity(ethnative.Wei(94)))
	if account, _ := d.Account(v.Sender); account.Balance != 94 {
		t.Fatal("RPC scaling changed ledger units")
	}
}

func TestEthereumNativeRPCInvalidInputIsReadOnly(t *testing.T) {
	vectors := loadRPCVectors(t)
	d := chain.NewDevnet(chain.DefaultNetworkConfig("testnet"))
	_ = d.SetEthereumNativeTransfers(true)
	_, _ = d.Faucet(vectors[0].Sender, 100)
	d.ProduceBlock()
	s := newServerWithConfig(d, ServerConfig{})
	for _, v := range vectors {
		if !v.Valid {
			if _, err := s.evmResult("eth_sendRawTransaction", []any{v.Raw}); err == nil {
				t.Fatalf("invalid %s accepted", v.Name)
			}
		}
	}
	to := "0x3535353535353535353535353535353535353535"
	for _, params := range [][]any{nil, {"bad"}, {map[string]any{}}, {map[string]any{"to": to, "value": "0x1"}}, {map[string]any{"to": to, "value": "0x01"}}, {map[string]any{"to": to, "value": ethnative.Quantity(ethnative.Wei(1)), "gas": "0x5208"}}, {map[string]any{"to": to, "value": ethnative.Quantity(ethnative.Wei(1)), "maxFeePerGas": "0x1"}}, {map[string]any{"to": to, "value": ethnative.Quantity(ethnative.Wei(1)), "data": "0x01"}}, {map[string]any{"to": to, "value": ethnative.Quantity(ethnative.Wei(1))}, "earliest"}} {
		if _, err := s.evmResult("eth_estimateGas", params); err == nil {
			t.Fatalf("invalid estimate accepted: %v", params)
		}
	}
	for _, method := range []string{"eth_maxPriorityFeePerGas", "eth_feeHistory", "eth_sendTransaction"} {
		if _, err := s.evmResult(method, nil); err == nil || err.(*rpcMethodError).code != -32004 {
			t.Fatalf("unsupported mode %s: %v", method, err)
		}
	}
	if _, err := s.evmResult("eth_gasPrice", []any{1}); err == nil || err.(*rpcMethodError).code != -32602 {
		t.Fatal("bad gasPrice params accepted")
	}
	if a, _ := d.Account(vectors[0].Sender); a.Balance != 100 || a.Nonce != 0 {
		t.Fatal("invalid RPC changed authoritative state")
	}
}

func TestEthereumRPCCORSSupportsBrowserWalletsWithoutBroadeningREST(t *testing.T) {
	d := chain.NewDevnet(chain.DefaultNetworkConfig("testnet"))
	handler := NewServer(d)
	for _, path := range []string{"/", "/evm"} {
		preflight := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodOptions, path, nil)
		req.Header.Set("Origin", "https://third-party-dapp.example")
		req.Header.Set("Access-Control-Request-Method", http.MethodPost)
		req.Header.Set("Access-Control-Request-Headers", "content-type")
		handler.ServeHTTP(preflight, req)
		if preflight.Code != http.StatusNoContent || preflight.Header().Get("Access-Control-Allow-Origin") != "*" || !strings.Contains(preflight.Header().Get("Access-Control-Allow-Methods"), http.MethodPost) || !strings.EqualFold(preflight.Header().Get("Access-Control-Allow-Headers"), "Content-Type") {
			t.Fatalf("RPC preflight %s unavailable: status=%d headers=%v", path, preflight.Code, preflight.Header())
		}

		response := httptest.NewRecorder()
		body := strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]}`)
		post := httptest.NewRequest(http.MethodPost, path, body)
		post.Header.Set("Content-Type", "application/json")
		post.Header.Set("Origin", "chrome-extension://wallet-test")
		handler.ServeHTTP(response, post)
		if response.Code != http.StatusOK || response.Header().Get("Access-Control-Allow-Origin") != "*" {
			t.Fatalf("RPC response %s unavailable cross-origin: status=%d headers=%v body=%s", path, response.Code, response.Header(), response.Body.String())
		}
	}

	rest := httptest.NewRecorder()
	handler.ServeHTTP(rest, httptest.NewRequest(http.MethodGet, "/status", nil))
	if rest.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Fatalf("authenticated/native REST inherited RPC wildcard CORS: %v", rest.Header())
	}
}

func TestEthereumFeesRemainReadableOnFrozenFollower(t *testing.T) {
	d := chain.NewDevnet(chain.DefaultNetworkConfig("testnet"))
	_ = d.SetEthereumNativeTransfers(true)
	marker := t.TempDir() + "/freeze"
	if err := os.WriteFile(marker, []byte("frozen"), 0600); err != nil {
		t.Fatal(err)
	}
	handler := mutationfreeze.Wrap(NewServerWithConfig(d, ServerConfig{ReadOnlyReplica: true}), marker)
	for _, body := range []string{`{"jsonrpc":"2.0","id":1,"method":"eth_gasPrice","params":[]}`, `[{"jsonrpc":"2.0","id":1,"method":"eth_chainId","params":[]},{"jsonrpc":"2.0","id":2,"method":"eth_gasPrice","params":[]}]`} {
		out := httptest.NewRecorder()
		handler.ServeHTTP(out, httptest.NewRequest(http.MethodPost, "/evm", strings.NewReader(body)))
		if out.Code != 200 || strings.Contains(out.Body.String(), `"error"`) {
			t.Fatalf("read blocked: %d %s", out.Code, out.Body.String())
		}
	}
	body := `[{"jsonrpc":"2.0","id":1,"method":"eth_gasPrice","params":[]},{"jsonrpc":"2.0","id":2,"method":"eth_sendRawTransaction","params":["0x01"]}]`
	out := httptest.NewRecorder()
	handler.ServeHTTP(out, httptest.NewRequest(http.MethodPost, "/evm", strings.NewReader(body)))
	if out.Code != 503 {
		t.Fatal("mixed write batch passed freeze")
	}
}

func nativeProjectionFixture(t testing.TB, count int) (*chain.Devnet, chain.Block) {
	t.Helper()
	d := chain.NewDevnet(chain.DefaultNetworkConfig("devnet"))
	if err := d.SetEthereumNativeTransfers(true); err != nil {
		t.Fatal(err)
	}
	for i := range count {
		address := fmt.Sprintf("0x%040x", 0x100+i)
		if _, err := d.Faucet(address, 1); err != nil {
			t.Fatal(err)
		}
	}
	return d, d.ProduceBlock()
}

func TestEthereumNativeFullBlockTransactionOrder(t *testing.T) {
	d, _ := nativeProjectionFixture(t, 3)
	const sender = "0x0000000000000000000000000000000000000100"
	const recipient = "0x0000000000000000000000000000000000000300"
	if _, err := d.Faucet(sender, 10); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Transfer(sender, recipient, 1); err != nil {
		t.Fatal(err)
	}
	block := d.ProduceBlock()
	pending, err := d.Faucet("0x0000000000000000000000000000000000000200", 1)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	query := func(method string, params ...any) any {
		t.Helper()
		var response map[string]any
		doRPC(t, server.URL, method, params, &response)
		result, ok := response["result"]
		if response["error"] != nil || !ok {
			t.Fatalf("%s: unexpected response %+v", method, response)
		}
		return result
	}
	wantRows := make([]any, len(block.Transactions))
	for i, tx := range block.Transactions {
		result := query("eth_getTransactionByHash", tx.Hash).(map[string]any)
		if result["transactionIndex"] != hexQuantity(uint64(i)) || result["hash"] != tx.Hash {
			t.Fatalf("transaction %d: %v", i, result)
		}
		wantRows[i] = result
	}
	for _, req := range []struct{ method, identifier string }{
		{"eth_getBlockByNumber", "latest"},
		{"eth_getBlockByNumber", "pending"},
		{"eth_getBlockByNumber", hexQuantity(block.Height)},
		{"eth_getBlockByHash", evmHash(block.Hash)},
	} {
		full := query(req.method, req.identifier, true).(map[string]any)
		short := query(req.method, req.identifier, false).(map[string]any)
		if full["hash"] != evmHash(block.Hash) || !reflect.DeepEqual(full["transactions"], wantRows) {
			t.Fatalf("%s %s full projection changed transaction rows: %v", req.method, req.identifier, full["transactions"])
		}
		hashes := make([]any, len(block.Transactions))
		for i, tx := range block.Transactions {
			hashes[i] = tx.Hash
		}
		if !reflect.DeepEqual(short["transactions"], hashes) || short["gasUsed"] != nativeTransferGasQuantity ||
			short["logsBloom"] == emptyNativeLogBloom {
			t.Fatalf("%s %s hash-only projection changed: %v", req.method, req.identifier, short)
		}
		delete(full, "transactions")
		delete(short, "transactions")
		if !reflect.DeepEqual(full, short) {
			t.Fatalf("%s %s projection changed block metadata", req.method, req.identifier)
		}
	}
	if result := query("eth_getTransactionByHash", pending.Hash).(map[string]any); result["transactionIndex"] != nil {
		t.Fatalf("pending ledger row has a transaction index: %v", result)
	}
	if result := query("eth_getTransactionByHash", "0x"+strings.Repeat("0", 64)); result != nil {
		t.Fatalf("missing transaction returned %v", result)
	}
	for _, full := range []bool{false, true} {
		if result := query("eth_getBlockByNumber", hexQuantity(block.Height+1), full); result != nil {
			t.Fatalf("missing block returned %v", result)
		}
	}
}

func TestLegacyEVMHashOnlyBlockMatchesFullBlock(t *testing.T) {
	d, block := nativeProjectionFixture(t, 3)
	if err := d.SetEthereumNativeTransfers(false); err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	for _, request := range []struct {
		method, identifier string
		count              int
	}{
		{"eth_getBlockByNumber", "latest", len(block.Transactions)},
		{"eth_getBlockByNumber", "pending", len(block.Transactions)},
		{"eth_getBlockByNumber", hexQuantity(block.Height), len(block.Transactions)},
		{"eth_getBlockByHash", evmHash(block.Hash), len(block.Transactions)},
		{"eth_getBlockByNumber", "earliest", 0},
	} {
		query := func(full bool) map[string]any {
			t.Helper()
			var response map[string]any
			doRPC(t, server.URL, request.method, []any{request.identifier, full}, &response)
			result, ok := response["result"].(map[string]any)
			if response["error"] != nil || !ok {
				t.Fatalf("%s %s: unexpected response %v", request.method, request.identifier, response)
			}
			return result
		}
		full, short := query(true), query(false)
		rows := full["transactions"].([]any)
		want := make([]any, len(rows))
		for i, row := range rows {
			want[i] = row.(map[string]any)["hash"]
		}
		if len(want) != request.count || !reflect.DeepEqual(short["transactions"], want) {
			t.Fatalf("%s %s: unexpected transaction hashes %v", request.method, request.identifier, short)
		}
		delete(full, "transactions")
		delete(short, "transactions")
		if !reflect.DeepEqual(full, short) {
			t.Fatalf("%s %s: block metadata changed: %v / %v", request.method, request.identifier, full, short)
		}
	}
}

func TestNativeBlockFeeGasMatchesPerTransactionSum(t *testing.T) {
	for _, fees := range [][]int64{
		nil, {0}, {1, 0, 1}, {1200}, {1201},
		{math.MaxInt64, math.MaxInt64}, {math.MinInt64, math.MinInt64},
		{math.MaxInt64, 2, math.MinInt64},
		{math.MinInt64, -3, math.MaxInt64, 4},
		{math.MaxInt64, 1, math.MinInt64, 1},
	} {
		var transactions []chain.Transaction
		want := new(big.Int)
		for _, fee := range fees {
			transactions = append(transactions, chain.Transaction{Fee: fee})
			want.Add(want, nativeFeeGas(fee))
		}
		if got := nativeBlockFeeGas(transactions); got.Cmp(want) != 0 {
			t.Errorf("fees %v: gas = %s, want %s", fees, got, want)
		}
		if got := nativeCumulativeReceiptGas(fees); got.Cmp(want) != 0 {
			t.Errorf("fees %v: hash-only gas = %s, want %s", fees, got, want)
		}
	}
}

func TestNativeCumulativeReceiptGasMatchesPerTransactionSum(t *testing.T) {
	for _, fees := range [][]int64{
		nil, {0}, {0, 1, 0, 2},
		{math.MaxInt64, math.MaxInt64}, {math.MinInt64, math.MinInt64},
		{math.MaxInt64, 1, math.MinInt64, 1},
	} {
		want := new(big.Int)
		for _, fee := range fees {
			want.Add(want, nativeFeeGas(fee))
		}
		if got := nativeCumulativeReceiptGas(fees); got.Cmp(want) != 0 {
			t.Errorf("fees %v: gas = %s, want %s", fees, got, want)
		}
	}
}

func BenchmarkEthereumNativeFullBlockProjection(b *testing.B) {
	for _, count := range []int{32, 256, 1200} {
		b.Run(fmt.Sprint(count), func(b *testing.B) {
			d, _ := nativeProjectionFixture(b, count)
			s := NewServer(d)
			payload := []byte(`{"jsonrpc":"2.0","id":1,"method":"eth_getBlockByNumber","params":["latest",true]}`)
			b.ReportAllocs()
			b.ResetTimer()
			for range b.N {
				out := httptest.NewRecorder()
				s.ServeHTTP(out, httptest.NewRequest(http.MethodPost, "/evm", bytes.NewReader(payload)))
				if out.Code != http.StatusOK || !bytes.Contains(out.Body.Bytes(), []byte(`"transactions":`)) {
					b.Fatalf("full block query failed: HTTP %d: %s", out.Code, out.Body.String())
				}
			}
		})
	}
}

func TestNativeLogsBloomCanonicalValues(t *testing.T) {
	address := "0x0000000000000000000000000000000000000100"
	topic := "0x" + strings.Repeat("ab", 32)
	logs := []chain.EVMLog{
		{Address: address, Topics: []string{topic}},
		{Address: address},
	}
	want := "0x" + strings.Repeat("00", 256)
	if got, err := nativeLogsBloom(nil); err != nil || got != want {
		t.Fatalf("empty bloom: got %s, error %v", got, err)
	}
	want = "0x00000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000040000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000400000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000080000000000000100000000000000000000"
	if got, err := nativeLogsBloom(logs); err != nil || got != want {
		t.Fatalf("canonical logs: got %s, error %v", got, err)
	}
	for _, log := range []chain.EVMLog{
		{Address: "0X" + address[2:]},
		{Address: address + "00"},
		{Address: address, Topics: []string{"0xAB" + topic[4:]}},
		{Address: address, Topics: []string{"0xgg" + topic[4:]}},
		{Address: address, Topics: []string{address}},
	} {
		got, err := nativeLogsBloom(append(logs, log))
		if got != "" || err == nil || err.Error() != "native event is not representable as Ethereum log data" {
			t.Fatalf("invalid log %+v: got %q, error %v", log, got, err)
		}
	}
}

func BenchmarkEthereumNativeTransactionLookup(b *testing.B) {
	for _, count := range []int{32, 256, 1200} {
		b.Run(fmt.Sprint(count), func(b *testing.B) {
			d, block := nativeProjectionFixture(b, count)
			tx := block.Transactions[count-1]
			s := NewServer(d)
			payload := []byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"eth_getTransactionByHash","params":[%q]}`, tx.Hash))
			want := []byte(fmt.Sprintf(`"transactionIndex":%q`, hexQuantity(uint64(count-1))))
			b.ReportAllocs()
			b.ResetTimer()
			for range b.N {
				out := httptest.NewRecorder()
				s.ServeHTTP(out, httptest.NewRequest(http.MethodPost, "/evm", bytes.NewReader(payload)))
				if out.Code != http.StatusOK || !bytes.Contains(out.Body.Bytes(), want) {
					b.Fatalf("transaction lookup: HTTP %d: %s", out.Code, out.Body.String())
				}
			}
		})
	}
}

func BenchmarkEthereumNativeBlockHashLookup(b *testing.B) {
	for _, count := range []int{32, 256, 4096} {
		b.Run(fmt.Sprint(count), func(b *testing.B) {
			d, _ := nativeProjectionFixture(b, 0)
			var block chain.Block
			for range count {
				block = d.ProduceBlock()
			}
			s := NewServer(d)
			hash := evmHash(block.Hash)
			payload := []byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"eth_getBlockByHash","params":[%q,false]}`, hash))
			want := []byte(fmt.Sprintf(`"hash":%q`, hash))
			b.ReportAllocs()
			b.ResetTimer()
			for range b.N {
				out := httptest.NewRecorder()
				s.ServeHTTP(out, httptest.NewRequest(http.MethodPost, "/evm", bytes.NewReader(payload)))
				if out.Code != http.StatusOK || !bytes.Contains(out.Body.Bytes(), want) {
					b.Fatalf("block hash lookup: HTTP %d: %s", out.Code, out.Body.String())
				}
			}
		})
	}
}

func BenchmarkEthereumNativeFilteredLogs(b *testing.B) {
	for _, count := range []int{32, 256, 1200} {
		b.Run(fmt.Sprint(count), func(b *testing.B) {
			d, block := nativeProjectionFixture(b, count)
			s := NewServer(d)
			log := block.Transactions[0].Logs[0]
			payload := []byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"eth_getLogs","params":[{"fromBlock":"0x1","toBlock":"0x1","address":["ynx_other","YNX_FAUCET"],"topics":[null,null,%q]}]}`, log.Topics[2]))
			want := []byte(fmt.Sprintf(`"transactionHash":%q`, log.TransactionHash))
			b.ReportAllocs()
			b.ResetTimer()
			for range b.N {
				out := httptest.NewRecorder()
				s.ServeHTTP(out, httptest.NewRequest(http.MethodPost, "/evm", bytes.NewReader(payload)))
				if out.Code != http.StatusOK || bytes.Count(out.Body.Bytes(), []byte(`"transactionHash":`)) != 1 ||
					!bytes.Contains(out.Body.Bytes(), want) {
					b.Fatalf("filtered logs: HTTP %d: %s", out.Code, out.Body.String())
				}
			}
		})
	}
}

func TestEVMLogQueryBlockRange(t *testing.T) {
	d, first := nativeProjectionFixture(t, 1)
	for range 6 {
		d.ProduceBlock()
	}
	if _, err := d.Faucet("0x0000000000000000000000000000000000000200", 1); err != nil {
		t.Fatal(err)
	}
	last := d.ProduceBlock()
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	for _, tc := range []struct {
		name   string
		bounds map[string]any
		want   []string
	}{
		{"inclusive", map[string]any{"fromBlock": "0x1", "toBlock": "0x8"}, []string{first.Transactions[0].Hash, last.Transactions[0].Hash}},
		{"latest-only", map[string]any{"fromBlock": "latest", "toBlock": "latest"}, []string{last.Transactions[0].Hash}},
		{"unbounded-start", map[string]any{"toBlock": "0x1"}, []string{first.Transactions[0].Hash}},
		{"max-end", map[string]any{"fromBlock": "0x2", "toBlock": "0xffffffffffffffff"}, []string{last.Transactions[0].Hash}},
		{"future", map[string]any{"fromBlock": "0xffffffffffffffff"}, nil},
		{"reversed", map[string]any{"fromBlock": "0x8", "toBlock": "0x1"}, nil},
		{"genesis-only", map[string]any{"toBlock": "earliest"}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var response map[string]any
			doRPC(t, server.URL, "eth_getLogs", []any{tc.bounds}, &response)
			logs, ok := response["result"].([]any)
			if response["error"] != nil || !ok || len(logs) != len(tc.want) {
				t.Fatalf("unexpected response %+v", response)
			}
			for i, log := range logs {
				if got := log.(map[string]any)["transactionHash"]; got != tc.want[i] {
					t.Errorf("log %d transaction hash %v, want %s", i, got, tc.want[i])
				}
			}
		})
	}
}

func BenchmarkEVMLogQueryBlockRange(b *testing.B) {
	for _, count := range []int{256, 4096, 32768} {
		b.Run(fmt.Sprint(count), func(b *testing.B) {
			d, _ := nativeProjectionFixture(b, 0)
			for range count - 1 {
				d.ProduceBlock()
			}
			tx, err := d.Faucet("0x0000000000000000000000000000000000000200", 1)
			if err != nil {
				b.Fatal(err)
			}
			d.ProduceBlock()
			handler := NewServer(d)
			payload := []byte(`{"jsonrpc":"2.0","id":1,"method":"eth_getLogs","params":[{"fromBlock":"latest","toBlock":"latest"}]}`)
			want := []byte(fmt.Sprintf(`"transactionHash":%q`, tx.Hash))
			b.ReportAllocs()
			b.ResetTimer()
			for range b.N {
				out := httptest.NewRecorder()
				handler.ServeHTTP(out, httptest.NewRequest(http.MethodPost, "/evm", bytes.NewReader(payload)))
				if out.Code != http.StatusOK || !bytes.Contains(out.Body.Bytes(), want) {
					b.Fatalf("filtered logs: HTTP %d: %s", out.Code, out.Body.String())
				}
			}
		})
	}
}

func TestEVMLogQueryBlockHash(t *testing.T) {
	d, first := nativeProjectionFixture(t, 1)
	if _, err := d.Faucet("0x0000000000000000000000000000000000000200", 1); err != nil {
		t.Fatal(err)
	}
	second := d.ProduceBlock()
	empty := d.ProduceBlock()
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	firstHash, secondHash := evmHash(first.Hash), evmHash(second.Hash)
	unknown := "0x" + strings.Repeat("0", 64)
	log := second.Transactions[0].Logs[0]
	for _, tc := range []struct {
		name   string
		filter map[string]any
		want   []string
		code   int
	}{
		{"first", map[string]any{"blockHash": firstHash}, []string{first.Transactions[0].Hash}, 0},
		{"second-with-topic", map[string]any{"blockHash": secondHash, "address": log.Address, "topics": []any{nil, nil, log.Topics[2]}}, []string{log.TransactionHash}, 0},
		{"no-topic-match", map[string]any{"blockHash": secondHash, "topics": []any{unknown}}, nil, 0},
		{"empty-block", map[string]any{"blockHash": evmHash(empty.Hash)}, nil, 0},
		{"unknown-block", map[string]any{"blockHash": unknown}, nil, -32000},
		{"from-conflict", map[string]any{"blockHash": secondHash, "fromBlock": "0x1"}, nil, -32602},
		{"to-conflict", map[string]any{"blockHash": secondHash, "toBlock": nil}, nil, -32602},
		{"invalid-type", map[string]any{"blockHash": 123}, nil, -32602},
		{"invalid-length", map[string]any{"blockHash": "0x01"}, nil, -32602},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var response map[string]any
			doRPC(t, server.URL, "eth_getLogs", []any{tc.filter}, &response)
			if tc.code != 0 {
				assertRPCErrorCode(t, response, float64(tc.code))
				if _, present := response["result"]; present {
					t.Fatalf("error included a result: %+v", response)
				}
				if tc.code == -32000 && response["error"].(map[string]any)["data"] != unknown {
					t.Fatalf("missing error data for requested block: %+v", response)
				}
				return
			}
			logs, ok := response["result"].([]any)
			if response["error"] != nil || !ok || len(logs) != len(tc.want) {
				t.Fatalf("unexpected response %+v", response)
			}
			for i, raw := range logs {
				log := raw.(map[string]any)
				if log["transactionHash"] != tc.want[i] || log["blockHash"] != tc.filter["blockHash"] {
					t.Errorf("log %d has the wrong transaction or block: %+v", i, log)
				}
			}
		})
	}
}

func BenchmarkEVMLogQueryDenseResponse(b *testing.B) {
	for _, count := range []int{32, 256, 1200} {
		b.Run(fmt.Sprint(count), func(b *testing.B) {
			d, block := nativeProjectionFixture(b, count)
			handler := NewServer(d)
			payload := []byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"eth_getLogs","params":[{"blockHash":%q}]}`, evmHash(block.Hash)))
			b.ReportAllocs()
			b.ResetTimer()
			for range b.N {
				out := httptest.NewRecorder()
				handler.ServeHTTP(out, httptest.NewRequest(http.MethodPost, "/evm", bytes.NewReader(payload)))
				if out.Code != http.StatusOK || bytes.Count(out.Body.Bytes(), []byte(`"transactionHash":`)) != count {
					b.Fatalf("log query failed: HTTP %d: %s", out.Code, out.Body.String())
				}
			}
		})
	}
}

func TestEVMBlockLocationReusePreservesRecordedTransactionLocation(t *testing.T) {
	hash := strings.Repeat("ab", 32)
	block := chain.Block{Height: 4, Hash: hash}
	location := newEVMBlockLocation(block)
	s := newServerWithConfig(chain.NewDevnet(chain.DefaultNetworkConfig("devnet")), ServerConfig{})
	for _, tx := range []chain.Transaction{
		{BlockNum: 4, BlockHash: hash},
		{BlockNum: 5, BlockHash: hash},
		{BlockNum: 4, BlockHash: strings.Repeat("cd", 32)},
		{BlockNum: 4, BlockHash: strings.ToUpper(hash)},
		{BlockHash: hash},
		{BlockNum: 4},
	} {
		legacy := evmTxWithValueAndGas(tx, "0x0", "0x5208", "0x1", &location)
		if want := evmTx(tx); !reflect.DeepEqual(legacy, want) {
			t.Errorf("legacy projection at %d/%q: got %+v, want %+v", tx.BlockNum, tx.BlockHash, legacy, want)
		}
		got, err := s.ethereumTransactionAtLocation(tx, 2, &location)
		want, wantErr := s.ethereumTransaction(tx, 2)
		if err != nil || wantErr != nil || !reflect.DeepEqual(got, want) {
			t.Errorf("native projection at %d/%q: got %+v (%v), want %+v (%v)", tx.BlockNum, tx.BlockHash, got, err, want, wantErr)
		}
	}
}

func TestHexQuantityMatchesPreviousEncoding(t *testing.T) {
	for _, value := range []uint64{0, 1, 15, 16, 255, 256, 4095, 4096, 1 << 63, math.MaxUint64} {
		want := "0x" + strconv.FormatUint(value, 16)
		if got := hexQuantity(value); got != want {
			t.Errorf("hexQuantity(%d) = %q, want %q", value, got, want)
		}
	}
}

func TestEVMLogResponsePreservesWireEncoding(t *testing.T) {
	logs := []chain.EVMLog{
		{Address: "<a>", BlockHash: "block", BlockNumber: 16, Data: "0xab", LogIndex: 3, Removed: true, TransactionHash: "tx", TransactionIndex: 1},
		{Topics: []string{}},
	}
	want := `[{"address":"\u003ca\u003e","blockHash":"block","blockNumber":"0x10","data":"0xab","logIndex":"0x3","removed":true,"topics":null,"transactionHash":"tx","transactionIndex":"0x1"},{"address":"","blockHash":"","blockNumber":"0x0","data":"","logIndex":"0x0","removed":false,"topics":[],"transactionHash":"","transactionIndex":"0x0"}]`
	if got, err := json.Marshal(evmLogs(logs)); err != nil || string(got) != want {
		t.Fatalf("unexpected log encoding: %s (%v)", got, err)
	}
	if got, err := json.Marshal(evmLogs(nil)); err != nil || string(got) != "[]" {
		t.Fatalf("unexpected empty log encoding: %s (%v)", got, err)
	}
}

func TestEVMLogQueryNullFilters(t *testing.T) {
	d, block := nativeProjectionFixture(t, 2)
	server := httptest.NewServer(NewServer(d))
	defer server.Close()

	first, second := block.Transactions[0], block.Transactions[1]
	both := []string{first.Hash, second.Hash}
	topic := first.Logs[0].Topics[2]
	for _, tc := range []struct {
		name  string
		extra map[string]any
		want  []string
	}{
		{"omitted", nil, both},
		{"null-address", map[string]any{"address": nil}, both},
		{"null-topics", map[string]any{"topics": nil}, both},
		{"null-with-topic", map[string]any{"topics": []any{nil, nil, []any{nil, topic}}}, both},
		{"topic-with-null", map[string]any{"topics": []any{nil, nil, []any{topic, nil}}}, both},
		{"or-without-null", map[string]any{"topics": []any{nil, nil, []any{topic}}}, []string{first.Hash}},
		{"string-topic", map[string]any{"topics": []any{nil, nil, topic}}, []string{first.Hash}},
		{"wildcard-keeps-other-positions", map[string]any{"topics": []any{"0x" + strings.Repeat("0", 64), nil, []any{nil, topic}}}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			filter := map[string]any{"blockHash": evmHash(block.Hash)}
			for name, value := range tc.extra {
				filter[name] = value
			}
			var response map[string]any
			doRPC(t, server.URL, "eth_getLogs", []any{filter}, &response)
			logs, ok := response["result"].([]any)
			if response["error"] != nil || !ok || len(logs) != len(tc.want) {
				t.Fatalf("unexpected response %+v", response)
			}
			for i, raw := range logs {
				if got := raw.(map[string]any)["transactionHash"]; got != tc.want[i] {
					t.Errorf("log %d transaction hash %v, want %s", i, got, tc.want[i])
				}
			}
		})
	}
}

func TestNativeLogsBloomRepeatedPositions(t *testing.T) {
	address := "0x0000000000000000000000000000000000000100"
	topic := func(digits string) string { return "0x" + strings.Repeat(digits, 32) }
	first := chain.EVMLog{Address: address, Topics: []string{topic("aa"), topic("bb"), topic("cc"), topic("dd"), topic("ee")}}
	second := chain.EVMLog{Address: address, Topics: []string{topic("aa"), topic("ef")}}
	third := chain.EVMLog{Address: "0x0000000000000000000000000000000000000200", Topics: first.Topics}
	want, err := nativeLogsBloom([]chain.EVMLog{first, second, third})
	if err != nil {
		t.Fatal(err)
	}
	if got, err := nativeLogsBloom([]chain.EVMLog{third, first, first, second, third, second}); err != nil || got != want {
		t.Fatalf("repeat or order changed bloom: %s (%v), want %s", got, err, want)
	}
	for _, bad := range []chain.EVMLog{{}, {Address: address, Topics: []string{""}}, {
		Address: address, Topics: []string{topic("aa"), topic("bb"), topic("cc"), topic("dd"), ""},
	}} {
		if got, err := nativeLogsBloom([]chain.EVMLog{first, first, bad}); err == nil || got != "" {
			t.Fatalf("invalid value after repeated logs: %s (%v)", got, err)
		}
	}
}

func BenchmarkEthereumNativeBlockBloom(b *testing.B) {
	for _, count := range []int{32, 256, 1200} {
		b.Run(fmt.Sprint(count), func(b *testing.B) {
			d, block := nativeProjectionFixture(b, count)
			handler := NewServer(d)
			payload := []byte(fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"eth_getBlockByHash","params":[%q,false]}`, evmHash(block.Hash)))
			want := []byte(block.Transactions[count-1].Hash)
			b.ReportAllocs()
			b.ResetTimer()
			for range b.N {
				out := httptest.NewRecorder()
				handler.ServeHTTP(out, httptest.NewRequest(http.MethodPost, "/evm", bytes.NewReader(payload)))
				if out.Code != http.StatusOK || !bytes.Contains(out.Body.Bytes(), want) || !bytes.Contains(out.Body.Bytes(), []byte(`"logsBloom":"0x`)) {
					b.Fatalf("block query failed: HTTP %d: %s", out.Code, out.Body.String())
				}
			}
		})
	}
}

func TestEVMBlockTransactionCount(t *testing.T) {
	for _, enabled := range []bool{false, true} {
		t.Run(fmt.Sprintf("native-transfers-%t", enabled), func(t *testing.T) {
			d, block := nativeProjectionFixture(t, 3)
			empty := d.ProduceBlock()
			if _, err := d.Faucet("0x0000000000000000000000000000000000000200", 1); err != nil {
				t.Fatal(err)
			}
			if err := d.SetEthereumNativeTransfers(enabled); err != nil {
				t.Fatal(err)
			}
			server := httptest.NewServer(NewServer(d))
			defer server.Close()

			const byNumber = "eth_getBlockTransactionCountByNumber"
			const byHash = "eth_getBlockTransactionCountByHash"
			for _, tc := range []struct {
				name, method string
				params       []any
				want         any
				errorCode    int
			}{
				{"number", byNumber, []any{"0x1"}, "0x3", 0},
				{"hash", byHash, []any{evmHash(block.Hash)}, "0x3", 0},
				{"empty-hash", byHash, []any{evmHash(empty.Hash)}, "0x0", 0},
				{"latest", byNumber, []any{"latest"}, "0x0", 0},
				{"earliest", byNumber, []any{"earliest"}, "0x0", 0},
				{"pending", byNumber, []any{"pending"}, nil, 0},
				{"future", byNumber, []any{"0xffffffffffffffff"}, nil, 0},
				{"absent-hash", byHash, []any{"0x" + strings.Repeat("0", 64)}, nil, 0},
				{"safe", byNumber, []any{"safe"}, nil, -39001},
				{"finalized", byNumber, []any{"finalized"}, nil, -39001},
				{"noncanonical-height", byNumber, []any{"0x01"}, nil, -32602},
				{"noncanonical-hash", byHash, []any{"0x" + strings.Repeat("A", 64)}, nil, -32602},
				{"wrong-type", byNumber, []any{1}, nil, -32602},
				{"missing-parameter", byHash, nil, nil, -32602},
				{"extra-parameter", byHash, []any{evmHash(block.Hash), false}, nil, -32602},
			} {
				t.Run(tc.name, func(t *testing.T) {
					var response map[string]any
					doRPC(t, server.URL, tc.method, tc.params, &response)
					if tc.errorCode != 0 {
						assertRPCErrorCode(t, response, float64(tc.errorCode))
						return
					}
					result, present := response["result"]
					if !present || result != tc.want || response["error"] != nil {
						t.Fatalf("expected result %v, got %+v", tc.want, response)
					}
				})
			}
		})
	}
}

func TestEVMTransactionByBlockIndex(t *testing.T) {
	const byNumber = "eth_getTransactionByBlockNumberAndIndex"
	const byHash = "eth_getTransactionByBlockHashAndIndex"
	for _, native := range []bool{false, true} {
		t.Run(fmt.Sprintf("native-%t", native), func(t *testing.T) {
			d, block := nativeProjectionFixture(t, 3)
			if _, err := d.Faucet("0x0000000000000000000000000000000000000200", 1); err != nil {
				t.Fatal(err)
			}
			if err := d.SetEthereumNativeTransfers(native); err != nil {
				t.Fatal(err)
			}
			server := httptest.NewServer(NewServer(d))
			defer server.Close()
			hash := evmHash(block.Hash)
			for _, tc := range []struct {
				name, method string
				params       []any
				index        int
				code         int
			}{
				{"first", byNumber, []any{"0x1", "0x0"}, 0, 0},
				{"middle", byHash, []any{hash, "0x1"}, 1, 0},
				{"last", byNumber, []any{"latest", "0x2"}, 2, 0},
				{"past-end", byHash, []any{hash, "0x3"}, -1, 0},
				{"huge-index", byHash, []any{hash, "0xffffffffffffffff"}, -1, 0},
				{"unknown-hash", byHash, []any{"0x" + strings.Repeat("0", 64), "0x0"}, -1, 0},
				{"unknown-height", byNumber, []any{"0x2", "0x0"}, -1, 0},
				{"pending", byNumber, []any{"pending", "0x0"}, -1, 0},
				{"earliest", byNumber, []any{"earliest", "0x0"}, -1, 0},
				{"finalized", byNumber, []any{"finalized", "0x0"}, -1, -39001},
				{"safe", byNumber, []any{"safe", "0x0"}, -1, -39001},
				{"wrong-index-type", byNumber, []any{"0x1", 1}, -1, -32602},
				{"noncanonical-index", byHash, []any{hash, "0x01"}, -1, -32602},
				{"overflow-index", byNumber, []any{"0x1", "0x10000000000000000"}, -1, -32602},
				{"noncanonical-height", byNumber, []any{"0x01", "0x0"}, -1, -32602},
				{"invalid-hash", byHash, []any{"0x01", "0x0"}, -1, -32602},
				{"missing-index", byHash, []any{hash}, -1, -32602},
				{"extra-arg", byNumber, []any{"0x1", "0x0", nil}, -1, -32602},
			} {
				t.Run(tc.name, func(t *testing.T) {
					var response map[string]any
					doRPC(t, server.URL, tc.method, tc.params, &response)
					if tc.code != 0 {
						assertRPCErrorCode(t, response, float64(tc.code))
						return
					}
					result, present := response["result"]
					if response["error"] != nil || !present {
						t.Fatalf("unexpected response %+v", response)
					}
					if tc.index < 0 {
						if result != nil {
							t.Fatalf("expected null, got %+v", result)
						}
						return
					}
					tx := result.(map[string]any)
					if tx["hash"] != block.Transactions[tc.index].Hash || tx["blockHash"] != hash ||
						tx["blockNumber"] != "0x1" || tx["transactionIndex"] != hexQuantity(uint64(tc.index)) {
						t.Fatalf("unexpected transaction location %+v", tx)
					}
					var byTransaction map[string]any
					doRPC(t, server.URL, "eth_getTransactionByHash", []any{tx["hash"]}, &byTransaction)
					expected := byTransaction["result"].(map[string]any)
					if !native {
						expected["transactionIndex"] = hexQuantity(uint64(tc.index))
					}
					if !reflect.DeepEqual(tx, expected) {
						t.Fatalf("indexed transaction differs from hash lookup: %+v, want %+v", tx, expected)
					}
				})
			}
		})
	}
}

func TestNativeBlockLogsBloomAcrossTransactions(t *testing.T) {
	_, block := nativeProjectionFixture(t, 3)
	var logs []chain.EVMLog
	for _, tx := range block.Transactions {
		logs = append(logs, tx.Logs...)
	}
	want, err := nativeLogsBloom(logs)
	if err != nil {
		t.Fatal(err)
	}
	block.Transactions = append(block.Transactions, chain.Transaction{})
	if got, err := nativeBlockLogsBloom(block.Transactions); err != nil || got != want {
		t.Fatalf("block bloom = %s (%v), want %s", got, err, want)
	}
	block.Transactions[len(block.Transactions)-1].Logs = []chain.EVMLog{{Address: ""}}
	if got, err := nativeBlockLogsBloom(block.Transactions); err == nil || got != "" {
		t.Fatalf("invalid later log returned %q (%v)", got, err)
	}
}

func TestEthereumNativeTransactionValueProjection(t *testing.T) {
	s := newServerWithConfig(chain.NewDevnet(chain.DefaultNetworkConfig("devnet")), ServerConfig{})
	for _, amount := range []int64{0, 1, 19, -1, math.MaxInt64, math.MinInt64} {
		for _, fee := range []int64{0, 1, 2, -1, math.MaxInt64, math.MinInt64} {
			tx := chain.Transaction{Amount: amount, Fee: fee}
			got, err := s.ethereumTransaction(tx, 0)
			if err != nil {
				t.Fatal(err)
			}
			if got.Value != ethnative.Quantity(ethnative.Wei(amount)) ||
				got.GasPrice != ethnative.Quantity(big.NewInt(ethnative.GasPriceWei)) ||
				got.Gas != ethnative.Quantity(nativeFeeGas(fee)) {
				t.Errorf("unexpected projection for amount %d and fee %d: %v", amount, fee, got)
			}
		}
	}
}

func TestEVMTransactionIndexWirePresence(t *testing.T) {
	d, block := nativeProjectionFixture(t, 1)
	pending, err := d.Faucet("0x0000000000000000000000000000000000000200", 1)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(NewServer(d))
	defer server.Close()
	for _, tc := range []struct {
		name         string
		native       bool
		hash         string
		index        any
		indexPresent bool
	}{
		{"legacy-pending", false, pending.Hash, nil, false},
		{"legacy-mined", false, block.Transactions[0].Hash, nil, false},
		{"native-pending", true, pending.Hash, nil, true},
		{"native-mined", true, block.Transactions[0].Hash, "0x0", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := d.SetEthereumNativeTransfers(tc.native); err != nil {
				t.Fatal(err)
			}
			var response map[string]any
			doRPC(t, server.URL, "eth_getTransactionByHash", []any{tc.hash}, &response)
			tx, ok := response["result"].(map[string]any)
			if !ok || tx["hash"] != tc.hash {
				t.Fatalf("wrong transaction: %v", response)
			}
			index, present := tx["transactionIndex"]
			if present != tc.indexPresent || index != tc.index {
				t.Fatalf("transactionIndex = %v, present = %v, want %v, present = %v", index, present, tc.index, tc.indexPresent)
			}
		})
	}
}
