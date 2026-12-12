package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestTransactionIndexProjectionKeepsOriginalsWithoutAmounts(t *testing.T) {
	const rpc = "https://rpc.example"
	const observed = "2026-11-29T10:00:00.123456789Z"
	hash := fmt.Sprintf("0x%064x", 71)
	block := fmt.Sprintf("%064x", 50)
	body := fmt.Sprintf(`{"transactions":[{"hash":%q,"blockNumber":50,"blockHash":%q,"timestamp":"2026-11-29T09:59:59.123456789Z","amount":9007199254740993}]}`, hash, block)
	original := readonlyReport{Status: "reported", Source: rpc + transactionIndexPath, ObservedAt: observed, Data: []byte(body)}
	got := transactionIndexReport(rpc, 100, original)
	var sample transactionIndexSample
	if got.Status != "reported" || json.Unmarshal(got.Data, &sample) != nil || sample.Version != transactionIndexVersion || sample.Classification != "RPC_ONLY" || sample.Authority || sample.Endpoint != original.Source || sample.ObservedAt != observed || sample.HeadHeight != "100" || sample.Returned != "1" || sample.Limit != "5" || len(sample.Transactions) != 1 {
		t.Fatalf("invalid projected report: %+v %+v", got, sample)
	}
	row := sample.Transactions[0]
	if row.Hash != hash || row.Height != "50" || row.BlockHash != block || row.Time != "2026-11-29T09:59:59.123456789Z" || row.Source != original.Source || row.ObservedAt != observed || strings.Contains(string(got.Data), "amount") || strings.Contains(string(got.Data), "9007199254740993") {
		t.Fatalf("original identity or bounded fields incorrect: %+v %s", row, got.Data)
	}
	if len(sample.BodySHA256) != 64 {
		t.Fatal("missing original response digest")
	}
	empty := transactionIndexReport(rpc, 100, readonlyReport{Status: "reported", Source: rpc + transactionIndexPath, ObservedAt: observed, Data: []byte(`{"transactions":[]}`)})
	var emptySample transactionIndexSample
	if empty.Status != "reported" || json.Unmarshal(empty.Data, &emptySample) != nil || emptySample.Returned != "0" || len(emptySample.Transactions) != 0 || emptySample.Authority {
		t.Fatal("actual empty index response not preserved as an empty source observation", empty)
	}
	nullEmpty := transactionIndexReport(rpc, 100, readonlyReport{Status: "reported", Source: rpc + transactionIndexPath, ObservedAt: observed, Data: []byte(`{"transactions":null,"page":1,"limit":5,"total":0,"nextPage":null}`)})
	if nullEmpty.Status != "reported" || json.Unmarshal(nullEmpty.Data, &emptySample) != nil || emptySample.Returned != "0" || emptySample.Transactions == nil || len(emptySample.Transactions) != 0 || emptySample.Authority {
		t.Fatal("confirmed empty null index response not preserved", nullEmpty)
	}
	indexerEmpty := transactionIndexReport(rpc, 100, readonlyReport{Status: "reported", Source: rpc + transactionIndexPath, ObservedAt: observed, Data: []byte(`{"transactions":null,"nextCursor":"","cursorVersion":1}`)})
	if indexerEmpty.Status != "reported" || json.Unmarshal(indexerEmpty.Data, &emptySample) != nil || emptySample.Returned != "0" || emptySample.Transactions == nil || len(emptySample.Transactions) != 0 || emptySample.Authority {
		t.Fatal("indexer v1 empty page not preserved", indexerEmpty)
	}
}

func TestTransactionIndexRejectsAmbiguousOrUnboundReports(t *testing.T) {
	const rpc = "https://rpc.example"
	const at = "2026-11-29T10:00:00Z"
	hash := fmt.Sprintf("%064x", 1)
	block := fmt.Sprintf("%064x", 2)
	row := fmt.Sprintf(`{"hash":%q,"blockNumber":50,"blockHash":%q,"timestamp":%q}`, hash, block, at)
	cases := map[string]string{
		"null":                 `{"transactions":null}`,
		"null-cursor-next":     `{"transactions":null,"nextCursor":"more","cursorVersion":1}`,
		"null-cursor-version":  `{"transactions":null,"nextCursor":"","cursorVersion":2}`,
		"null-cursor-extra":    `{"transactions":null,"nextCursor":"","cursorVersion":1,"unmappedTransactions":[{}]}`,
		"null-positive-total":  `{"transactions":null,"page":1,"limit":5,"total":1,"nextPage":null}`,
		"null-wrong-page":      `{"transactions":null,"page":2,"limit":5,"total":0,"nextPage":null}`,
		"null-next-page":       `{"transactions":null,"page":1,"limit":5,"total":0,"nextPage":2}`,
		"null-unmapped":        `{"transactions":null,"page":1,"limit":5,"total":0,"nextPage":null,"unmappedTransactions":[{}]}`,
		"null-invalid-order":   `{"transactions":null,"page":1,"limit":5,"total":0,"nextPage":null,"transactionOrder":{}}`,
		"empty-unmapped":       `{"transactions":[],"unmappedTransactions":[{}]}`,
		"empty-pq-batch":       `{"transactions":[],"pqBatches":[{}]}`,
		"empty-order":          `{"transactions":[],"transactionOrder":[{}]}`,
		"empty-imported-order": `{"transactions":[],"importedTransactionOrder":[{}]}`,
		"empty-invalid-order":  `{"transactions":[],"transactionOrder":{}}`,
		"missing":              `{}`,
		"duplicate-key":        `{"transactions":[],"transactions":[]}`,
		"duplicate-hash":       `{"transactions":[` + row + `,` + row + `]}`,
		"future-height":        fmt.Sprintf(`{"transactions":[{"hash":%q,"blockNumber":101,"blockHash":%q,"timestamp":%q}]}`, hash, block, at),
		"invalid-date":         fmt.Sprintf(`{"transactions":[{"hash":%q,"blockNumber":50,"blockHash":%q,"timestamp":"2026-02-30T10:00:00Z"}]}`, hash, block),
		"too-many":             `{"transactions":[` + strings.TrimSuffix(strings.Repeat(row+",", 6), ",") + `]}`,
	}
	for name, body := range cases {
		t.Run(name, func(t *testing.T) {
			got := transactionIndexReport(rpc, 100, readonlyReport{Status: "reported", Source: rpc + transactionIndexPath, ObservedAt: at, Data: []byte(body)})
			want := "INVALID_INDEX_REPORT"
			if name == "empty-unmapped" || name == "empty-pq-batch" || name == "empty-order" || name == "empty-imported-order" {
				want = "INDEX_OTHER_TRANSACTIONS"
			}
			if got.Status != "unavailable" || got.Code != want || len(got.Data) != 0 {
				t.Fatalf("accepted %s: %+v", name, got)
			}
		})
	}
	wrong := transactionIndexReport(rpc, 100, readonlyReport{Status: "reported", Source: rpc + "/other", ObservedAt: at, Data: []byte(`{"transactions":[]}`)})
	if wrong.Status != "unavailable" || wrong.Code != "INVALID_INDEX_REPORT" {
		t.Fatal("wrong source accepted", wrong)
	}
	zero := transactionIndexReport(rpc, 0, readonlyReport{Status: "reported", Source: rpc + transactionIndexPath, ObservedAt: at, Data: []byte(`{"transactions":[]}`)})
	if zero.Code != "STATUS_HEIGHT_NOT_SUPPLIED" {
		t.Fatal("missing head accepted", zero)
	}
	failure := transactionIndexReport(rpc, 100, readonlyReport{Status: "unavailable", Code: "RPC_HTTP_ERROR", Source: rpc + transactionIndexPath, ObservedAt: at, LatencyMicros: "42", UpstreamHTTPStatus: 405})
	if failure.Status != "unavailable" || failure.Code != "RPC_HTTP_ERROR" || failure.UpstreamHTTPStatus != 405 || failure.ObservedAt != at || failure.LatencyMicros != "42" {
		t.Fatal("source failure changed", failure)
	}
}

func TestTransactionIndexTimestampOrderCanDifferFromHeight(t *testing.T) {
	const rpc = "https://rpc.example"
	const at = "2026-11-29T10:00:00Z"
	block := fmt.Sprintf("%064x", 9)
	hashes := []string{fmt.Sprintf("%064x", 1), fmt.Sprintf("%064x", 2), fmt.Sprintf("%064x", 3)}
	body := fmt.Sprintf(`{"transactions":[{"hash":%q,"blockNumber":49,"blockHash":%q,"timestamp":%q},{"hash":%q,"blockNumber":50,"blockHash":%q,"timestamp":%q},{"hash":%q,"blockNumber":50,"blockHash":%q,"timestamp":%q}]}`, hashes[0], block, at, hashes[1], block, at, hashes[2], block, at)
	got := transactionIndexReport(rpc, 100, readonlyReport{Status: "reported", Source: rpc + transactionIndexPath, ObservedAt: at, Data: []byte(body)})
	var sample transactionIndexSample
	if got.Status != "reported" || json.Unmarshal(got.Data, &sample) != nil || sample.Returned != "3" || len(sample.Transactions) != 3 {
		t.Fatalf("valid timestamp-ordered source rejected: %+v", got)
	}
	if sample.Transactions[0].Hash != hashes[1] || sample.Transactions[1].Hash != hashes[2] || sample.Transactions[2].Hash != hashes[0] || sample.Authority || sample.Classification != "RPC_ONLY" {
		t.Fatalf("height sort lost source records or equal-height order: %+v", sample)
	}
}

func TestTransactionIndexFallbackRequiresOriginalMissingBlockLists(t *testing.T) {
	window := sampleTestWindow(t, 4, func(_ int, block map[string]any, _ *readonlyReport) { block["transactions"] = nil })
	missing := transactionSampleReport("https://rpc.example", 4, fmt.Sprintf("%064x", 4), window)
	if !shouldReadTransactionIndex(missing) {
		t.Fatal("all original lists absent did not permit the fixed index read")
	}
	var sample transactionSample
	if json.Unmarshal(missing.Data, &sample) != nil {
		t.Fatal("invalid sample fixture")
	}
	for _, edit := range []func(*transactionSample){
		func(v *transactionSample) { v.Code = "EMPTY" },
		func(v *transactionSample) { v.Code = "PARTIAL" },
		func(v *transactionSample) { v.Classification = "STATE_VERIFIED" },
		func(v *transactionSample) { v.Authority = true },
		func(v *transactionSample) { v.Blocks[0].Code = "RPC_UNAVAILABLE" },
		func(v *transactionSample) { v.Returned = "1" },
		func(v *transactionSample) { v.Truncated = true },
		func(v *transactionSample) { v.ValidTransactions = "1" },
		func(v *transactionSample) { v.Blocks[0].BlockHash = nil },
		func(v *transactionSample) { v.Blocks[0].Time = nil },
		func(v *transactionSample) { v.Blocks[0].BodySHA256 = nil },
	} {
		var changed transactionSample
		if json.Unmarshal(missing.Data, &changed) != nil {
			t.Fatal("invalid sample fixture")
		}
		edit(&changed)
		raw, _ := json.Marshal(changed)
		if shouldReadTransactionIndex(readonlyReport{Status: "reported", Data: raw}) {
			t.Fatalf("ambiguous sample selected index: %+v", changed)
		}
	}
}

func TestNetworkTransactionIndexFixedReadThroughOriginalHelper(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Errorf("unexpected method %s", r.Method)
			http.Error(w, "method", 405)
			return
		}
		switch r.URL.Path {
		case "/status":
			fmt.Fprintf(w, `{"height":4,"latestBlockHash":"%064x"}`, 4)
		case "/validators":
			fmt.Fprint(w, `{"validators":[]}`)
		case "/blocks/4", "/blocks/3", "/blocks/2", "/blocks/1":
			var height int
			if _, err := fmt.Sscanf(r.URL.Path, "/blocks/%d", &height); err != nil {
				t.Error(err)
				return
			}
			fmt.Fprintf(w, `{"height":%d,"hash":"%064x","parentHash":"%064x","time":"2026-11-29T09:59:59Z","transactions":null}`, height, height, height-1)
		case "/txs":
			calls.Add(1)
			if r.URL.RawQuery != "page=1&limit=5" {
				t.Errorf("unexpected index query %q", r.URL.RawQuery)
			}
			// The indexer can return a newer timestamp at a lower height.
			fmt.Fprintf(w, `{"transactions":[{"hash":"0x%064x","blockNumber":2,"blockHash":"%064x","timestamp":"2026-11-29T09:00:01Z","amount":9007199254740993},{"hash":"0x%064x","blockNumber":3,"blockHash":"%064x","timestamp":"2026-11-29T09:00:00Z"}]}`, 7, 2, 8, 3)
		default:
			t.Errorf("unexpected source route %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	_, server := fixture(t, upstream.URL)
	ticket := pair(t, server)
	status, body := call(t, server, "/api/node-report", server.URL, ticket, struct{}{})
	if status != 200 || body["classification"] != "RPC_ONLY" {
		t.Fatal(status, body)
	}
	reports := body["reports"].(map[string]any)
	r := reports["transactionIndex"].(map[string]any)
	raw, _ := json.Marshal(r["data"])
	var index transactionIndexSample
	if r["status"] != "reported" || json.Unmarshal(raw, &index) != nil || index.Authority || index.HeadHeight != "4" || index.Returned != "2" || len(index.Transactions) != 2 || index.Transactions[0].Height != "3" || index.Transactions[1].Height != "2" || calls.Load() != 1 || strings.Contains(string(raw), "amount") {
		t.Fatal("fixed index not projected", r, calls.Load())
	}
}

func TestNetworkTransactionIndexStartsWhileValidatorsPending(t *testing.T) {
	indexStarted := make(chan struct{})
	blocksReplied := make(chan struct{})
	var blockCount atomic.Int32
	var validatorTimedOut atomic.Bool
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/status":
			fmt.Fprintf(w, `{"height":4,"latestBlockHash":"%064x"}`, 4)
		case "/validators":
			// Do not start the concurrency deadline while status/block reads
			// are still pending on a loaded test runner.
			select {
			case <-blocksReplied:
			case <-r.Context().Done():
				return
			}
			select {
			case <-indexStarted:
			case <-time.After(2 * time.Second):
				validatorTimedOut.Store(true)
			}
			fmt.Fprint(w, `{"validators":[]}`)
		case "/blocks/4", "/blocks/3", "/blocks/2", "/blocks/1":
			var height int
			if _, err := fmt.Sscanf(r.URL.Path, "/blocks/%d", &height); err != nil {
				t.Error(err)
				return
			}
			fmt.Fprintf(w, `{"height":%d,"hash":"%064x","parentHash":"%064x","time":"2026-11-29T09:59:59Z","transactions":null}`, height, height, height-1)
			if blockCount.Add(1) == 4 {
				close(blocksReplied)
			}
		case "/txs":
			close(indexStarted)
			fmt.Fprint(w, `{"transactions":[]}`)
		default:
			t.Errorf("unexpected source route %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	_, server := fixture(t, upstream.URL)
	ticket := pair(t, server)
	status, body := call(t, server, "/api/node-report", server.URL, ticket, struct{}{})
	if status != http.StatusOK || validatorTimedOut.Load() {
		t.Fatalf("index waited for validator: status=%d validatorTimeout=%v", status, validatorTimedOut.Load())
	}
	reports := body["reports"].(map[string]any)
	if reports["transactionIndex"].(map[string]any)["status"] != "reported" || reports["validators"].(map[string]any)["status"] != "reported" {
		t.Fatal("parallel observations not retained", reports)
	}
}

func TestNetworkTransactionIndexFailureKeepsOriginalSnapshot(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/status":
			fmt.Fprintf(w, `{"height":4,"latestBlockHash":"%064x"}`, 4)
		case "/validators":
			fmt.Fprint(w, `{"validators":[]}`)
		case "/blocks/4", "/blocks/3", "/blocks/2", "/blocks/1":
			var height int
			if _, err := fmt.Sscanf(r.URL.Path, "/blocks/%d", &height); err != nil {
				t.Error(err)
				return
			}
			fmt.Fprintf(w, `{"height":%d,"hash":"%064x","parentHash":"%064x","time":"2026-11-29T09:59:59Z","transactions":null}`, height, height, height-1)
		case "/txs":
			calls.Add(1)
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		default:
			t.Errorf("unexpected source route %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	_, server := fixture(t, upstream.URL)
	ticket := pair(t, server)
	status, body := call(t, server, "/api/node-report", server.URL, ticket, struct{}{})
	if status != 200 || body["classification"] != "RPC_ONLY" {
		t.Fatal(status, body)
	}
	reports := body["reports"].(map[string]any)
	index := reports["transactionIndex"].(map[string]any)
	if index["status"] != "unavailable" || index["code"] != "RPC_HTTP_ERROR" || index["upstreamHttpStatus"] != float64(405) || calls.Load() != 1 {
		t.Fatal("index failure was lost or retried", index, calls.Load())
	}
	if reports["status"].(map[string]any)["status"] != "reported" || reports["recentBlocks"].(map[string]any)["status"] != "reported" {
		t.Fatal("auxiliary index failure discarded the snapshot", reports)
	}
}

func TestNetworkTransactionIndexTimeoutKeepsOriginalSnapshot(t *testing.T) {
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/status":
			fmt.Fprintf(w, `{"height":4,"latestBlockHash":"%064x"}`, 4)
		case "/validators":
			fmt.Fprint(w, `{"validators":[]}`)
		case "/blocks/4", "/blocks/3", "/blocks/2", "/blocks/1":
			var height int
			if _, err := fmt.Sscanf(r.URL.Path, "/blocks/%d", &height); err != nil {
				t.Error(err)
				return
			}
			fmt.Fprintf(w, `{"height":%d,"hash":"%064x","parentHash":"%064x","time":"2026-11-29T09:59:59Z","transactions":null}`, height, height, height-1)
		case "/txs":
			calls.Add(1)
			select {
			case <-r.Context().Done():
			case <-time.After(10 * time.Second):
				t.Error("index request was not cancelled")
			}
		default:
			t.Errorf("unexpected source route %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	_, server := fixture(t, upstream.URL)
	ticket := pair(t, server)
	started := time.Now()
	status, body := call(t, server, "/api/node-report", server.URL, ticket, struct{}{})
	if status != 200 || time.Since(started) >= 9*time.Second {
		t.Fatal("index consumed the snapshot deadline", status, time.Since(started))
	}
	reports := body["reports"].(map[string]any)
	index := reports["transactionIndex"].(map[string]any)
	if index["status"] != "unavailable" || index["code"] != "INDEX_TIMEOUT" || calls.Load() != 1 || reports["status"].(map[string]any)["status"] != "reported" || reports["recentBlocks"].(map[string]any)["status"] != "reported" {
		t.Fatal("timeout lost, retried, or discarded the snapshot", index, calls.Load(), reports)
	}
}
