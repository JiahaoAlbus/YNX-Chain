package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/receipt"
	"github.com/JiahaoAlbus/YNX-Chain/internal/bftgateway"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
)

func TestOriginalProofCollectorPendingAndFailureFeedback(t *testing.T) {
	const upstreamText = "private upstream error body"
	native := "0x" + strings.Repeat("ab", 32)
	index := uint32(0)
	pending, err := json.Marshal(bftgateway.PQFinalityView{
		Version: receipt.PQCollectorVersion, Source: "configured-comet-rpc", Status: "pending",
		NativeTransactionHash: native, ABCITransactionHash: knownTx, ExecutionHeight: 9, CometIndex: &index,
		ObservedExecutionStatus: "partial", ProofVerification: "not-performed",
	})
	if err != nil {
		t.Fatal(err)
	}
	body := string(pending)
	wrong := strings.Replace(body, knownTx, native, 1)
	for _, tc := range []struct {
		name             string
		upstream, lookup int
		collector, body  string
	}{
		{"normal-pending", 202, 200, "PROOF_PENDING", body},
		{"oversize-accepted-body", 202, 502, "INVALID_PROOF_SOURCE_RESPONSE", body + strings.Repeat(" ", 4<<20)},
		{"wrong-pending-target", 202, 502, "INVALID_PROOF_SOURCE_RESPONSE", wrong},
		{"unsupported-accepted-body", 202, 502, "INVALID_PROOF_SOURCE_RESPONSE", upstreamText},
		{"ambiguity", 202, 502, "INVALID_PROOF_SOURCE_RESPONSE", strings.Replace(body, `"status":"pending"`, `"status":"pending","status":"pending"`, 1)},
		{"authority-claim", 202, 502, "INVALID_PROOF_SOURCE_RESPONSE", strings.Replace(body, `"independentFinality":false`, `"independentFinality":true`, 1)},
		{"pending-full-proof-claim", 202, 502, "INVALID_PROOF_SOURCE_RESPONSE", strings.TrimSuffix(body, "}") + `,"proof":{}}`},
		{"404", 404, 502, "PROOF_NOT_SUPPLIED", upstreamText},
		{"401", 401, 502, "RPC_HTTP_ERROR", upstreamText},
		{"403", 403, 502, "RPC_HTTP_ERROR", upstreamText},
		{"405", 405, 502, "RPC_HTTP_ERROR", upstreamText},
		{"429", 429, 502, "RPC_HTTP_ERROR", upstreamText},
		{"503", 503, 502, "RPC_HTTP_ERROR", upstreamText},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := "/txs/" + knownTx
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet || r.URL.RawQuery != "" {
					t.Error("non-original collector request")
					return
				}
				switch r.URL.Path {
				case path:
					fmt.Fprint(w, `{"status":"observed"}`)
				case path + "/pq-finality-proof":
					w.WriteHeader(tc.upstream)
					io.WriteString(w, tc.body)
				default:
					t.Error("unexpected upstream path", r.URL.Path)
					http.NotFound(w, r)
				}
			}))
			t.Cleanup(upstream.Close)
			h, s := fixture(t, upstream.URL)
			clientStore(t, h)
			ticket := pair(t, s)
			input := map[string]string{"txId": knownTx}
			checkView := func(v any) {
				t.Helper()
				view, ok := v.(map[string]any)
				if !ok || view["level"] != receipt.RPCOnly || view["reason"] != tc.collector || view["txId"] != knownTx ||
					view["executionVerified"] != false || view["fundsVerified"] != false || view["abciResultVerified"] != false ||
					view["nativeGrant"] != false || view["executionOutcome"] != nil {
					t.Fatalf("wrong proof projection: %+v", view)
				}
			}
			status, out := call(t, s, "/api/lookup-proof", s.URL, ticket, input)
			if status != tc.lookup {
				t.Errorf("lookup HTTP %d %+v", status, out)
			}
			if tc.lookup == 200 {
				checkView(out["view"])
			} else if out["error"] != tc.collector || out["upstreamStatus"] != float64(tc.upstream) || out["view"] != nil {
				t.Errorf("lookup failure mapping %+v", out)
			}
			status, out = call(t, s, "/api/client-receipt", s.URL, ticket, input)
			if status != 200 {
				t.Fatalf("receipt HTTP %d %+v", status, out)
			}
			checkView(out["view"])
			if out["view"].(map[string]any)["source"] != upstream.URL+path+"/pq-finality-proof" || out["reportedBy"] != upstream.URL+path {
				t.Fatalf("proof source was confused with original transaction report: %+v", out)
			}
			collection, ok := out["proofCollection"].(map[string]any)
			if !ok || collection["status"] != "unavailable" || collection["code"] != tc.collector ||
				collection["source"] != upstream.URL+path+"/pq-finality-proof" || collection["upstreamStatus"] != nil || collection["data"] != nil {
				t.Errorf("proof collection %+v", collection)
			}
			var expectedHTTP any
			if tc.upstream != http.StatusAccepted {
				expectedHTTP = float64(tc.upstream)
			}
			if collection["upstreamHttpStatus"] != expectedHTTP {
				t.Errorf("wrong original status: %+v", collection)
			}
			if out["reportText"] != `{"status":"observed"}` {
				t.Errorf("bare report was lost: %+v", out)
			}
			status, out = call(t, s, "/api/receipt", s.URL, ticket, map[string]string{"id": out["receiptId"].(string)})
			raw, err := json.Marshal(out)
			if status != 200 || err != nil || strings.Contains(string(raw), upstreamText) || strings.Contains(string(raw), "independentFinality") {
				t.Fatalf("historical transport readback %d %s", status, raw)
			}
			historical := out["receipt"].(map[string]any)
			if out["historical"] != true || out["authority"] != false || historical["proofCollection"].(map[string]any)["code"] != tc.collector {
				t.Errorf("lost original diagnostic %+v", out)
			}
			if historical["proofCollection"].(map[string]any)["upstreamHttpStatus"] != expectedHTTP {
				t.Errorf("historical original status lost: %+v", historical)
			}
			checkView(historical["view"])
			if historical["view"].(map[string]any)["source"] != upstream.URL+path+"/pq-finality-proof" || historical["reportedBy"] != upstream.URL+path {
				t.Fatalf("historical source differs from original observation: %+v", historical)
			}
		})
	}
}

func TestOriginalProofPendingPinnedTarget(t *testing.T) {
	native := "0x" + strings.Repeat("ab", 32)
	dir := t.TempDir()
	hostPath, binaryPath := filepath.Join(dir, "context.json"), filepath.Join(dir, "unused-verifier")
	hostRaw := []byte(`{"version":"YNX-CONSENSUS-TRANSACTION-PROOF-TRUST/v1","expectedTransaction":{"transactionHash":"` + knownTx +
		`","nativeWireHash":"` + native + `","transactionType":"` + consensus.PQActionType + `","index":"2","block":{"headerHeight":"9"}}}`)
	binaryRaw := []byte("opaque public fixture: 202 must never execute this")
	if err := os.WriteFile(hostPath, hostRaw, 0400); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(binaryPath, binaryRaw, 0500); err != nil {
		t.Fatal(err)
	}

	index := uint32(2)
	matching := bftgateway.PQFinalityView{
		Version: receipt.PQCollectorVersion, Source: "configured-comet-rpc", Status: "pending",
		NativeTransactionHash: native, ABCITransactionHash: knownTx, ExecutionHeight: 9, CometIndex: &index,
		ObservedExecutionStatus: "committed", ProofVerification: "not-performed",
	}
	for _, tc := range []struct {
		name   string
		change func(*bftgateway.PQFinalityView)
	}{
		{"original", nil},
		{"wrong-native", func(v *bftgateway.PQFinalityView) {
			v.NativeTransactionHash = "0x" + strings.Repeat("cd", 32)
		}},
		{"wrong-height", func(v *bftgateway.PQFinalityView) { v.ExecutionHeight++ }},
		{"wrong-index", func(v *bftgateway.PQFinalityView) {
			i := *v.CometIndex + 1
			v.CometIndex = &i
		}},
		{"closed-before-response", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			verifier, err := receipt.OpenPQCommandVerifier(binaryPath, commandDigest(binaryRaw), hostPath, commandDigest(hostRaw))
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = verifier.Close() })
			observed := matching
			if tc.change != nil {
				tc.change(&observed)
			}
			raw, err := json.Marshal(observed)
			if err != nil {
				t.Fatal(err)
			}
			path := "/txs/" + knownTx + "/pq-action-finality-proof"
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet || r.URL.RawQuery != "" {
					t.Error("non-original collector request")
					return
				}
				switch r.URL.Path {
				case "/txs/" + native:
					_, _ = io.WriteString(w, `{"status":"observed"}`)
				case path:
					if tc.name == "closed-before-response" {
						if err := verifier.Close(); err != nil {
							t.Errorf("close original verifier: %v", err)
						}
					}
					w.WriteHeader(http.StatusAccepted)
					_, _ = w.Write(raw)
				default:
					t.Errorf("wrong pinned collector path: %s", r.URL.Path)
					http.NotFound(w, r)
				}
			}))
			t.Cleanup(upstream.Close)
			h, s := fixture(t, upstream.URL)
			h.pqCommand = verifier
			clientStore(t, h)
			ticket := pair(t, s)
			input := map[string]string{"txId": native} // Route is the pinned outer ABCI identity.
			routes := []string{"/api/lookup-proof", "/api/client-receipt"}
			if tc.name == "closed-before-response" {
				// Close during the original automatic RPC before it can publish
				// pending. A subsequent direct call would fail at CollectorPath.
				routes = []string{"/api/client-receipt"}
			}
			for _, route := range routes {
				status, response := call(t, s, route, s.URL, ticket, input)
				if route == "/api/lookup-proof" && tc.change != nil {
					if status != http.StatusBadGateway || response["error"] != "INVALID_PROOF_SOURCE_RESPONSE" ||
						response["upstreamStatus"] != float64(http.StatusAccepted) || response["view"] != nil {
						t.Fatalf("mismatched pinned pending was accepted: HTTP %d %+v", status, response)
					}
					continue
				}
				reason := "PROOF_PENDING"
				if tc.change != nil || tc.name == "closed-before-response" {
					reason = "INVALID_PROOF_SOURCE_RESPONSE"
				}
				v, ok := response["view"].(map[string]any)
				if !ok || status != http.StatusOK || v["level"] != receipt.RPCOnly || v["reason"] != reason ||
					v["txId"] != native || v["abciResultVerified"] != false || v["fundsVerified"] != false ||
					v["nativeGrant"] != false || v["executionOutcome"] != nil {
					t.Fatalf("pending did not stay bound and RPC_ONLY: %s HTTP %d %+v", route, status, response)
				}
			}
		})
	}
}

func TestProofCollectionSourceUnconfiguredTargetDoesNotClaimRequest(t *testing.T) {
	native := "0x" + strings.Repeat("ab", 32)
	other := "0x" + strings.Repeat("cd", 32)
	dir := t.TempDir()
	hostPath, binaryPath := filepath.Join(dir, "context.json"), filepath.Join(dir, "unused-verifier")
	hostRaw := []byte(`{"version":"YNX-CONSENSUS-TRANSACTION-PROOF-TRUST/v1","expectedTransaction":{"transactionHash":"` + knownTx + `","nativeWireHash":"` + native + `","transactionType":"` + consensus.PQActionType + `","index":"2","block":{"headerHeight":"9"}}}`)
	binaryRaw := []byte("opaque public fixture: no verifier execution")
	if err := os.WriteFile(hostPath, hostRaw, 0400); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(binaryPath, binaryRaw, 0500); err != nil {
		t.Fatal(err)
	}
	verifier, err := receipt.OpenPQCommandVerifier(binaryPath, commandDigest(binaryRaw), hostPath, commandDigest(hostRaw))
	if err != nil {
		t.Fatal(err)
	}
	defer verifier.Close()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/txs/"+other {
			t.Errorf("unexpected proof or request path: %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
			return
		}
		_, _ = io.WriteString(w, `{"status":"observed"}`)
	}))
	defer upstream.Close()
	h, s := fixture(t, upstream.URL)
	h.pqCommand = verifier
	clientStore(t, h)
	ticket := pair(t, s)
	status, out := call(t, s, "/api/client-receipt", s.URL, ticket, map[string]string{"txId": other})
	if status != http.StatusOK {
		t.Fatalf("client receipt HTTP %d %+v", status, out)
	}
	view, ok := out["view"].(map[string]any)
	if !ok || view["level"] != receipt.RPCOnly || view["reason"] != "TARGET_NOT_CONFIGURED" || view["source"] != "" || out["reportedBy"] != upstream.URL+"/txs/"+other {
		t.Fatalf("unrequested source incorrectly attributed: %+v", out)
	}
	collection, ok := out["proofCollection"].(map[string]any)
	if !ok || collection["source"] != "" || collection["code"] != "TARGET_NOT_CONFIGURED" {
		t.Fatalf("unexpected collection: %+v", out)
	}
	status, out = call(t, s, "/api/receipt", s.URL, ticket, map[string]string{"id": out["receiptId"].(string)})
	if status != http.StatusOK || out["historical"] != true {
		t.Fatalf("historical receipt HTTP %d %+v", status, out)
	}
	historical := out["receipt"].(map[string]any)
	if historical["view"].(map[string]any)["source"] != "" || historical["reportedBy"] != upstream.URL+"/txs/"+other {
		t.Fatalf("historical unrequested source changed: %+v", historical)
	}
}
