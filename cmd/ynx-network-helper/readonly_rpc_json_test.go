package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/receipt"
)

// Controlled public-HTTP source fixtures only. No real RPC, node operation,
// independent proof or production authorization is established by these tests.
func TestReadonlyRPCJSONDuplicateStatusDoesNotReadBlocks(t *testing.T) {
	for name, body := range map[string]string{
		"plain":   `{"height":1,"height":2}`,
		"escaped": `{"height":1,"he\u0069ght":2}`,
		"nested":  `{"height":2,"metadata":{"x":1,"\u0078":2}}`,
	} {
		t.Run(name, func(t *testing.T) {
			var blocks atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet {
					t.Errorf("unexpected source write %s", r.Method)
				}
				switch r.URL.Path {
				case "/status":
					io.WriteString(w, body)
				case "/validators":
					io.WriteString(w, `{"validators":[]}`)
				default:
					blocks.Add(1)
					io.WriteString(w, `{"height":2,"transactions":null}`)
				}
			}))
			defer upstream.Close()
			_, server := fixture(t, upstream.URL)
			ticket := pair(t, server)
			status, out := call(t, server, "/api/node-report", server.URL, ticket, struct{}{})
			if status != http.StatusOK || out["classification"] != receipt.RPCOnly {
				t.Fatal(status, out)
			}
			reports := out["reports"].(map[string]any)
			r := reports["status"].(map[string]any)
			if r["status"] != "unavailable" || r["code"] != "RPC_INVALID_JSON" || r["data"] != nil {
				t.Errorf("ambiguous status was not rejected: %v", r)
			}
			if blocks.Load() != 0 {
				t.Errorf("ambiguous height triggered %d block source reads", blocks.Load())
			}
			if reports["validators"].(map[string]any)["status"] != "reported" {
				t.Fatal("independent valid source suppressed", reports)
			}
		})
	}
}

func TestReadonlyRPCJSONNestedDuplicateSourcesStayPartial(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/status":
			io.WriteString(w, `{"height":2}`)
		case "/validators":
			io.WriteString(w, `{"validators":[{"power":1,"p\u006fwer":2}]}`)
		case "/blocks/2":
			io.WriteString(w, `{"height":2,"transactions":[{"hash":"first","hash":"second"}]}`)
		case "/blocks/1":
			io.WriteString(w, `{"height":1,"transactions":null}`)
		default:
			t.Errorf("unexpected source route %s", r.URL.Path)
		}
	}))
	defer upstream.Close()
	_, server := fixture(t, upstream.URL)
	ticket := pair(t, server)
	_, out := call(t, server, "/api/node-report", server.URL, ticket, struct{}{})
	reports := out["reports"].(map[string]any)
	for _, name := range []string{"validators", "latestBlock"} {
		r := reports[name].(map[string]any)
		if r["status"] != "unavailable" || r["code"] != "RPC_INVALID_JSON" || r["data"] != nil {
			t.Errorf("ambiguous %s accepted: %v", name, r)
		}
	}
	window := reports["recentBlocks"].(map[string]any)["data"].(map[string]any)["blocks"].([]any)
	if len(window) != 2 || window[1].(map[string]any)["status"] != "reported" {
		t.Fatal("valid adjacent block lost", window)
	}
}

func TestReadonlyRPCJSONStructuralBoundsAndOriginalLexemes(t *testing.T) {
	for name, item := range map[string]struct {
		raw   []byte
		valid bool
	}{
		"lexemes":                {[]byte(" {\n\t\"amount\":9007199254740993,\"fraction\":0.012300,\"exponent\":1.2300e+300,\"unboundedExponent\":1e99999,\"negativeZero\":-0.0,\"nested\":[{\"x\":1},{\"x\":2}]} \n"), true},
		"depth64":                {[]byte(strings.Repeat("[", 64) + "0" + strings.Repeat("]", 64)), true},
		"depth65":                {[]byte(strings.Repeat("[", 65) + "0" + strings.Repeat("]", 65)), false},
		"distinctScopesAndCases": {[]byte(`{"height":1,"Height":2,"nested":[{"x":1},{"x":2}]}`), true},
		// Two array delimiter tokens plus 262142 numeric values exactly meet
		// the structural budget. This remains below the existing byte limit.
		"tokensAtLimit":   {[]byte("[" + strings.Repeat("0,", 262141) + "0]"), true},
		"tokensOverLimit": {[]byte("[" + strings.Repeat("0,", 262142) + "0]"), false},
		"trailing":        {[]byte(`{"height":1} {"height":2}`), false},
		"invalidUTF8":     {[]byte{'{', '"', 'x', '"', ':', '"', 0xff, '"', '}'}, false},
	} {
		t.Run(name, func(t *testing.T) {
			original := bytes.Clone(item.raw)
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Write(item.raw)
			}))
			defer upstream.Close()
			h := &helper{rpc: upstream.URL, client: upstream.Client()}
			report := h.readReport(context.Background(), "/status", 1<<20)
			if item.valid {
				if report.Status != "reported" || !bytes.Equal(report.Data, original) {
					t.Fatalf("legal RPC numeric/raw bytes changed or rejected: %s %s", report.Status, report.Code)
				}
			} else if report.Status != "unavailable" || report.Code != "RPC_INVALID_JSON" || report.Data != nil {
				t.Fatalf("structural limit not enforced: %s %s", report.Status, report.Code)
			}
			if !bytes.Equal(item.raw, original) {
				t.Fatal("validation mutated upstream bytes")
			}
		})
	}
}

func TestReadonlyRPCJSONTokenBudgetCountsObjectKeys(t *testing.T) {
	var raw strings.Builder
	raw.WriteByte('{')
	for i := 0; i < 131071; i++ {
		if i > 0 {
			raw.WriteByte(',')
		}
		raw.WriteByte('"')
		raw.WriteString(strconv.Itoa(i))
		raw.WriteString(`":0`)
	}
	atLimit := raw.String() + "}"
	if !validReadonlyRPCJSON([]byte(atLimit)) {
		t.Fatal("exact object key/value token budget rejected")
	}
	if validReadonlyRPCJSON([]byte(raw.String() + `,"extra":0}`)) {
		t.Fatal("object keys were not counted toward the token budget")
	}
}

func TestReadonlyRPCJSONReceiptKeepsExactReportTextAndRejectsAmbiguity(t *testing.T) {
	const original = " {\n \"amount\":9007199254740993, \"fee\":0.012300, \"rate\":1.25e+2, \"status\":\"reported\"\n} \n"
	var bad atomic.Bool
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/pq-finality-proof") {
			http.NotFound(w, r)
			return
		}
		if bad.Load() {
			io.WriteString(w, `{"amount":1,"\u0061mount":2}`)
		} else {
			io.WriteString(w, original)
		}
	}))
	defer upstream.Close()
	h, server := fixture(t, upstream.URL)
	clientStore(t, h)
	ticket := pair(t, server)
	for _, ambiguous := range []bool{false, true} {
		bad.Store(ambiguous)
		status, out := call(t, server, "/api/client-receipt", server.URL, ticket, map[string]string{"txId": knownTx})
		if status != http.StatusOK || out["view"].(map[string]any)["level"] != receipt.RPCOnly {
			t.Fatal(status, out)
		}
		collection := out["reportCollection"].(map[string]any)
		if ambiguous {
			if collection["code"] != "RPC_INVALID_JSON" || collection["status"] != "unavailable" || out["report"] != nil || out["reportText"] != nil {
				t.Fatal("ambiguous bare report persisted as a normal report", out)
			}
			continue
		}
		if out["reportText"] != original || collection["status"] != "reported" {
			t.Fatal("original report text was re-encoded", out)
		}
		recordID := out["receiptId"].(string)
		stored, ok := h.receipts.Get(recordID)
		if !ok || stored.ReportText != original || !json.Valid(stored.Report) {
			t.Fatal("stored original report changed", stored)
		}
		_, history := call(t, server, "/api/receipt", server.URL, ticket, map[string]string{"id": recordID})
		if history["historical"] != true || history["authority"] != false || history["receipt"].(map[string]any)["reportText"] != original {
			t.Fatal("historical report text lost original lexemes", history)
		}
	}
}
