package main

import (
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/receipt"
)

func TestTransactionSampleOriginalNonemptyString(t *testing.T) {
	for _, original := range []string{"reported original", fmt.Sprintf("%064x", 21), "2026-11-08T00:00:00.123456789Z"} {
		raw, _ := json.Marshal(original)
		got, ok := sampleString(raw)
		if !ok || got != original {
			t.Fatalf("nonempty original lexeme lost: got %q ok%t want %q", got, ok, original)
		}
	}
	for _, raw := range []string{`null`, `1`, `false`, `""`, `{}`} {
		if _, ok := sampleString([]byte(raw)); ok {
			t.Fatal("non-string/empty source admitted", raw)
		}
	}
}

func sampleTestBlock(height uint64, list any) map[string]any {
	return map[string]any{"height": height, "hash": fmt.Sprintf("%064x", height), "parentHash": fmt.Sprintf("%064x", height-1), "time": "2026-11-08T00:00:00.123456789Z", "transactions": list}
}
func sampleTestWindow(t *testing.T, height uint64, mutate func(int, map[string]any, *readonlyReport)) readonlyReport {
	t.Helper()
	count := 4
	if height < uint64(count) {
		count = int(height)
	}
	blocks := make([]readonlyReport, count)
	for i := range blocks {
		h := height - uint64(i)
		b := sampleTestBlock(h, []any{})
		r := readonlyReport{Status: "reported", Source: "https://rpc.example/blocks/" + strconv.FormatUint(h, 10), ObservedAt: "2026-11-08T01:02:03.456789123Z"}
		if mutate != nil {
			mutate(i, b, &r)
		}
		if len(r.Data) == 0 {
			r.Data, _ = json.Marshal(b)
		}
		blocks[i] = r
	}
	raw, _ := json.Marshal(map[string]any{"version": "YNX-NETWORK-RPC-BLOCK-WINDOW/v1", "headHeight": strconv.FormatUint(height, 10), "blocks": blocks})
	return readonlyReport{Status: "reported", Source: "https://rpc.example", Data: raw}
}
func sampleTestProjection(t *testing.T, height uint64, window readonlyReport) transactionSample {
	t.Helper()
	r := transactionSampleReport("https://rpc.example", height, fmt.Sprintf("%064x", height), window)
	var s transactionSample
	if r.Status != "reported" || r.Source != "https://rpc.example" || r.ObservedAt == "" || json.Unmarshal(r.Data, &s) != nil || s.Version != transactionSampleVersion || s.Classification != receipt.RPCOnly || s.Authority {
		t.Fatal("sample promoted/invalid", r, s)
	}
	return s
}

func TestTransactionSampleOriginalBlockContracts(t *testing.T) {
	t.Run("native-outer-order-before-legacy-and-no-member-inference", func(t *testing.T) {
		s := sampleTestProjection(t, 4, sampleTestWindow(t, 4, func(i int, b map[string]any, _ *readonlyReport) {
			if i == 0 {
				b["transactions"] = nil
				b["cometTransactionCount"] = 2
				b["transactionOrder"] = []any{map[string]any{"hash": fmt.Sprintf("%064x", 41), "cometIndex": 0, "height": 4, "type": "pq.whole.v1"}, map[string]any{"hash": fmt.Sprintf("%064x", 42), "cometIndex": 1, "height": 4, "type": "unmapped-pq"}}
				b["pqBatches"] = []any{map[string]any{"results": []any{map[string]any{"hash": fmt.Sprintf("%064x", 999), "success": true}}}}
				b["authority"], b["level"] = true, "STATE_VERIFIED"
			}
		}))
		if s.Code != "REPORTED" || !s.ListsComplete || s.ValidTransactions != "2" || s.Returned != "2" || s.Transactions[0].Hash != fmt.Sprintf("%064x", 42) || s.Blocks[0].Format == nil || *s.Blocks[0].Format != "transactionOrder" || *s.Blocks[0].ReportedTransactions != "2" {
			t.Fatal("native outer identity lost or member counted", s)
		}
		for _, tx := range s.Transactions {
			if tx.Height != "4" || tx.BlockHash != fmt.Sprintf("%064x", 4) || tx.Source != "https://rpc.example/blocks/4" || tx.ObservedAt != "2026-11-08T01:02:03.456789123Z" || tx.Time != "2026-11-08T00:00:00.123456789Z" {
				t.Fatal("transaction detached from actual read block provenance", tx)
			}
		}
	})
	t.Run("empty-null-missing-and-malformed-distinct", func(t *testing.T) {
		for name, want := range map[string]string{"empty": "EMPTY", "null": "NOT_SUPPLIED", "missing": "NOT_SUPPLIED", "bad-native": "INVALID_REPORT", "bad-hashes": "INVALID_REPORT"} {
			t.Run(name, func(t *testing.T) {
				s := sampleTestProjection(t, 1, sampleTestWindow(t, 1, func(_ int, b map[string]any, _ *readonlyReport) {
					switch name {
					case "null":
						b["transactions"] = nil
					case "missing":
						delete(b, "transactions")
					case "bad-native":
						b["transactionOrder"], b["transactions"] = nil, []any{fmt.Sprintf("%064x", 1)}
					case "bad-hashes":
						b["transactions"] = []any{"<script>bad</script>", map[string]any{"hash": 9}}
					}
				}))
				if s.Code != want || s.ListsComplete != (name == "empty") || len(s.Transactions) != 0 {
					t.Fatal("unknown/malformed list was reported empty or native fell back", s)
				}
			})
		}
	})
	t.Run("bounded-visible-limit-is-not-a-chain-count", func(t *testing.T) {
		s := sampleTestProjection(t, 1, sampleTestWindow(t, 1, func(_ int, b map[string]any, _ *readonlyReport) {
			var entries []any
			for i := 0; i < 25; i++ {
				entries = append(entries, fmt.Sprintf("%064x", i+1))
			}
			b["transactions"] = entries
		}))
		if s.Returned != "20" || !s.Truncated || !s.ListsComplete || s.ValidTransactions != "25" || s.RequestedBlocks != "1" || s.FromHeight != "1" || s.ToHeight != "1" || s.Transactions[0].Hash != fmt.Sprintf("%064x", 25) {
			t.Fatal("bounded sample concealed omitted transactions", s)
		}
	})
	t.Run("height-hash-collection-and-row-binding", func(t *testing.T) {
		for _, mode := range []string{"height", "hash", "source", "time", "duplicate-json", "row-height", "row-block", "native-index", "native-height", "count"} {
			t.Run(mode, func(t *testing.T) {
				s := sampleTestProjection(t, 1, sampleTestWindow(t, 1, func(_ int, b map[string]any, r *readonlyReport) {
					b["transactions"] = []any{map[string]any{"hash": fmt.Sprintf("%064x", 2)}}
					switch mode {
					case "height":
						b["height"] = 2
					case "hash":
						b["hash"] = fmt.Sprintf("%064x", 3)
					case "source":
						r.Source = "https://other.example/blocks/1"
					case "time":
						b["time"] = "not-time"
					case "duplicate-json":
						r.Data = json.RawMessage(`{"height":1,"height":2}`)
					case "row-height":
						b["transactions"] = []any{map[string]any{"hash": fmt.Sprintf("%064x", 2), "blockNumber": 2}}
					case "row-block":
						b["transactions"] = []any{map[string]any{"hash": fmt.Sprintf("%064x", 2), "blockHash": fmt.Sprintf("%064x", 3)}}
					case "native-index", "native-height":
						index, height := 0, 1
						if mode == "native-index" {
							index = 9
						} else {
							height = 9
						}
						b["transactionOrder"] = []any{map[string]any{"hash": fmt.Sprintf("%064x", 2), "cometIndex": index, "height": height}}
						b["cometTransactionCount"] = 1
					case "count":
						b["cometTransactionCount"] = 2
					}
				}))
				if s.ListsComplete || s.Code == "EMPTY" || s.Code == "REPORTED" || mode != "count" && len(s.Transactions) != 0 {
					t.Fatal("unbound/incomplete data became a complete sample", s)
				}
			})
		}
	})
	t.Run("partial-block-and-duplicate-preserve-uncertainty", func(t *testing.T) {
		s := sampleTestProjection(t, 2, sampleTestWindow(t, 2, func(i int, b map[string]any, r *readonlyReport) {
			b["transactions"] = []any{fmt.Sprintf("%064x", 99)}
			if i == 1 {
				r.Status, r.Code = "unavailable", "RPC_HTTP_ERROR"
			}
		}))
		if s.Code != "PARTIAL" || s.ListsComplete || s.AcceptedBlocks != "1" || s.Blocks[1].Code != "RPC_HTTP_ERROR" || s.Returned != "1" {
			t.Fatal(s)
		}
		s = sampleTestProjection(t, 2, sampleTestWindow(t, 2, func(_ int, b map[string]any, _ *readonlyReport) { b["transactions"] = []any{fmt.Sprintf("%064x", 99)} }))
		if s.ListsComplete || s.DuplicateTransactions != "1" || s.ValidTransactions != "1" || s.Transactions[0].Height != "2" {
			t.Fatal("duplicate hash was counted as two transactions or newest provenance lost", s)
		}
	})
	t.Run("original-uint64-height-never-crosses-float", func(t *testing.T) {
		s := sampleTestProjection(t, math.MaxUint64, sampleTestWindow(t, math.MaxUint64, func(i int, b map[string]any, _ *readonlyReport) {
			if i == 0 {
				b["transactions"] = []any{map[string]any{"hash": fmt.Sprintf("%064x", 55), "blockNumber": uint64(math.MaxUint64), "amount": uint64(9007199254740993)}}
			}
		}))
		if s.HeadHeight != "18446744073709551615" || s.FromHeight != "18446744073709551612" || len(s.Transactions) != 1 || s.Transactions[0].Height != s.HeadHeight {
			t.Fatal("source uint64 was rounded or amount projected", s)
		}
	})
}

func TestTransactionSampleFixedHTTPAndOriginalVerificationHandoff(t *testing.T) {
	var mu sync.Mutex
	paths := map[string]int{}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		paths[r.URL.Path]++
		mu.Unlock()
		if r.Method != "GET" || r.URL.RawQuery != "" {
			t.Error("sampler selected non-fixed read", r.Method, r.URL)
		}
		switch r.URL.Path {
		case "/status":
			fmt.Fprintf(w, `{"height":4,"latestBlockHash":"%064x"}`, 4)
		case "/validators":
			io.WriteString(w, `{"validators":[]}`)
		case "/blocks/4", "/blocks/3", "/blocks/2", "/blocks/1":
			h, _ := strconv.ParseUint(strings.TrimPrefix(r.URL.Path, "/blocks/"), 10, 64)
			b := sampleTestBlock(h, []any{})
			if h == 4 {
				b["transactions"], b["cometTransactionCount"] = nil, 1
				b["transactionOrder"] = []any{map[string]any{"hash": knownTx, "cometIndex": 0, "height": 4, "type": "pq.whole.v1"}}
			}
			_ = json.NewEncoder(w).Encode(b)
		case "/txs/" + knownTx:
			fmt.Fprintf(w, `{"hash":%q,"level":"STATE_VERIFIED","amount":9007199254740993}`, knownTx)
		case "/txs/" + knownTx + "/pq-finality-proof":
			http.NotFound(w, r)
		default:
			t.Error("unexpected RPC source route", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	h, server := fixture(t, upstream.URL)
	clientStore(t, h)
	ticket := pair(t, server)
	code, body := call(t, server, "/api/node-report", server.URL, ticket, struct{}{})
	if code != 200 {
		t.Fatal(code, body)
	}
	if p := os.Getenv("YNX_NETWORK_TRANSACTION_SAMPLE_CONTRACT_EVIDENCE"); p != "" {
		raw, _ := json.MarshalIndent(body, "", "  ")
		f, err := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			t.Fatal(err)
		}
		_, writeErr := f.Write(raw)
		closeErr := f.Close()
		if writeErr != nil || closeErr != nil {
			t.Fatal(writeErr, closeErr)
		}
	}
	sampleRaw, _ := json.Marshal(body["reports"].(map[string]any)["recentTransactions"].(map[string]any)["data"])
	var sample transactionSample
	if json.Unmarshal(sampleRaw, &sample) != nil || sample.Returned != "1" || sample.Transactions[0].Hash != knownTx || sample.Authority {
		t.Fatal("normal report did not produce original outer transaction", string(sampleRaw))
	}
	mu.Lock()
	if len(paths) != 6 {
		t.Error("sample added reads beyond status/validators/original4blocks", paths)
	}
	mu.Unlock()
	code, saved := call(t, server, "/api/client-receipt", server.URL, ticket, map[string]any{"txId": sample.Transactions[0].Hash})
	view, _ := saved["view"].(map[string]any)
	if code != 200 || saved["txId"] != knownTx || view["level"] != receipt.RPCOnly || saved["receiptId"] == nil || !strings.Contains(saved["reportText"].(string), "9007199254740993") {
		t.Fatal("sample click bypassed original receipt/verifier or invented proof", code, saved)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(paths) != 8 || paths["/txs/"+knownTx] != 1 || paths["/txs/"+knownTx+"/pq-finality-proof"] != 1 {
		t.Fatal("selected transaction was replaced or retried through a different source", paths)
	}
}

// Explicit opt-in only. Ordinary CI never relies on a public endpoint. This
// bounded read selects only the already configured default fixed RPC source;
// failures are preserved in the report, not fabricated into an empty sample.
func TestTransactionSampleConfiguredPublicReadback(t *testing.T) {
	if os.Getenv("YNX_NETWORK_TRANSACTION_SAMPLE_REAL_READ") != "1" {
		t.Skip("explicit bounded public readback only; no CI network dependency")
	}
	_, server := fixture(t, "https://rpc.ynxweb4.com")
	ticket := pair(t, server)
	began := time.Now()
	code, body := call(t, server, "/api/node-report", server.URL, ticket, struct{}{})
	if code != 200 || body["classification"] != receipt.RPCOnly {
		t.Fatal(code, body)
	}
	if p := os.Getenv("YNX_NETWORK_TRANSACTION_SAMPLE_EVIDENCE"); p != "" {
		raw, _ := json.MarshalIndent(map[string]any{"beganAt": began.UTC().Format(time.RFC3339Nano), "finishedAt": time.Now().UTC().Format(time.RFC3339Nano), "seconds": time.Since(began).Seconds(), "source": "https://rpc.ynxweb4.com", "response": body, "authority": false}, "", "  ")
		f, err := os.OpenFile(p, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			t.Fatal(err)
		}
		_, err = f.Write(raw)
		closeErr := f.Close()
		if err != nil || closeErr != nil {
			t.Fatal(err, closeErr)
		}
	}
	report := body["reports"].(map[string]any)["recentTransactions"].(map[string]any)
	t.Logf("fixed public read classification=RPC_ONLY elapsed=%v reportStatus=%v code=%v sample=%v", time.Since(began), report["status"], report["code"], report["data"])
}
