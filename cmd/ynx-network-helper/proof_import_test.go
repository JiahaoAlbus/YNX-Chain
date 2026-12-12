package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/receipt"
)

func TestProofImportFormatAndOriginalFields(t *testing.T) {
	_, server := fixture(t, "https://rpc.example")
	ticket := pair(t, server)
	pq := `{"version":"` + receipt.PQCollectorVersion + `","source":"collector-data","status":"observed","nativeTransactionHash":"` + knownTx + `","executionHeight":"9007199254740993","independentFinality":true,"proofVerification":"reported"}`
	input := func(proof string) string { return `{"txId":"` + knownTx + `","proof":` + proof + `}` }
	for _, tc := range []struct {
		name, body, code, source, height string
		status                           int
	}{
		{"legacy without version", input(`{"source":"original-classic","height":"11"}`), "NOT_SUPPLIED", "original-classic", "11", http.StatusOK},
		{"original PQ fields", input(pq), "NOT_SUPPLIED", "collector-data", "9007199254740993", http.StatusOK},
		{"original PQ duplicate field reaches strict collector", input(strings.Replace(pq, `"status":"observed"`, `"status":"first","status":"observed"`, 1)), "BAD_PROOF", "", "", http.StatusOK},
		{"unsupported version", input(`{"version":"next-proof/v2","source":"looks-classic"}`), "INVALID_PROOF", "", "", http.StatusBadRequest},
		{"version appears after classic fields", input(`{"source":"looks-classic","version":null}`), "INVALID_PROOF", "", "", http.StatusBadRequest},
		{"noncanonical version name", input(strings.Replace(pq, `"version"`, `"VERSION"`, 1)), "INVALID_PROOF", "", "", http.StatusBadRequest},
		{"duplicate version falls back to classic", input(strings.Replace(pq, `"source"`, `"version":"next-proof/v2","source"`, 1)), "INVALID_PROOF", "", "", http.StatusBadRequest},
		{"escaped duplicate version stays ambiguous", input(strings.Replace(pq, `"version"`, `"vers\u0069on":"next-proof/v2","version"`, 1)), "INVALID_PROOF", "", "", http.StatusBadRequest},
		{"legacy duplicate field", input(`{"source":"original","source":"replacement"}`), "INVALID_PROOF", "", "", http.StatusBadRequest},
		{"missing proof object", input(`null`), "INVALID_PROOF", "", "", http.StatusBadRequest},
		{"duplicate proof envelope", `{"txId":"` + knownTx + `","proof":` + pq + `,"proof":{}}`, "INVALID_JSON", "", "", http.StatusBadRequest},
		{"duplicate target envelope", `{"txId":"` + knownTx + `","txId":"` + knownTx + `","proof":{}}`, "INVALID_JSON", "", "", http.StatusBadRequest},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req, err := http.NewRequest(http.MethodPost, server.URL+"/api/verify", strings.NewReader(tc.body))
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("Origin", server.URL)
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Authorization", "Bearer "+ticket)
			res, err := server.Client().Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			var out map[string]any
			if err := json.NewDecoder(res.Body).Decode(&out); err != nil {
				t.Fatal(err)
			}
			if res.StatusCode != tc.status {
				t.Fatalf("verify HTTP %d, want %d: %+v", res.StatusCode, tc.status, out)
			}
			if tc.status == http.StatusOK {
				if out["level"] != receipt.RPCOnly || out["reason"] != tc.code || out["source"] != tc.source || out["height"] != tc.height {
					t.Fatalf("unexpected proof view: %+v", out)
				}
			} else if out["error"] != tc.code || out["level"] != nil {
				t.Fatalf("unexpected proof rejection: %+v", out)
			}
		})
	}
}
