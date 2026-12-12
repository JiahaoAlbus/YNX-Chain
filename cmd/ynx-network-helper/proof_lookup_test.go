package main

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/receipt"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
)

func TestLookupProofUsesPinnedABCITransactionHash(t *testing.T) {
	t.Run("generic", func(t *testing.T) {
		assertPinnedCollectorRoute(t, consensus.PQTransferType, "/pq-finality-proof")
	})
	t.Run("typed-action", func(t *testing.T) {
		assertPinnedCollectorRoute(t, consensus.PQActionType, "/pq-action-finality-proof")
	})
}

func assertPinnedCollectorRoute(t *testing.T, kind, suffix string) {
	t.Helper()
	abci := knownTx
	native := "0x" + strings.Repeat("ab", 32)
	dir := t.TempDir()
	contextFile := filepath.Join(dir, "context.json")
	contextBytes := []byte(`{"version":"YNX-CONSENSUS-TRANSACTION-PROOF-TRUST/v1",` +
		`"expectedTransaction":{"transactionHash":"` + abci + `","nativeWireHash":"` + native + `",` +
		`"transactionType":"` + kind + `","index":"0","block":{"headerHeight":"9"}}}`)
	if err := os.WriteFile(contextFile, contextBytes, 0400); err != nil {
		t.Fatal(err)
	}
	// This route-only fixture never supplies a proof or runs a verifier.
	executable := filepath.Join(dir, "unused-verifier")
	code := []byte("route-only fixture")
	if err := os.WriteFile(executable, code, 0500); err != nil {
		t.Fatal(err)
	}
	verifier, err := receipt.OpenPQCommandVerifier(executable, commandDigest(code), contextFile, commandDigest(contextBytes))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = verifier.Close() })
	path := "/txs/" + abci + suffix
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && (r.URL.Path == "/txs/"+abci || r.URL.Path == "/txs/"+native) {
			_, _ = io.WriteString(w, `{"source":"route-fixture"}`)
			return
		}
		if r.Method != http.MethodGet || r.URL.Path != path {
			t.Errorf("collector expects %s, got %s %s", path, r.Method, r.URL)
			http.NotFound(w, r)
			return
		}
		_, _ = io.WriteString(w, `{"version":"`+receipt.PQCollectorVersion+`","source":"route-fixture",`+
			`"status":"observed","abciTransactionHash":"`+abci+`","nativeTransactionHash":"`+native+`",`+
			`"executionHeight":"9","cometIndex":0,"independentFinality":false,"proofVerification":"not-performed"}`)
	}))
	t.Cleanup(upstream.Close)
	h, s := fixture(t, upstream.URL)
	h.pqCommand = verifier
	clientStore(t, h)
	ticket := pair(t, s)
	for _, tx := range []string{abci, native} {
		status, out := call(t, s, "/api/lookup-proof", s.URL, ticket, map[string]string{"txId": tx})
		view, ok := out["view"].(map[string]any)
		if status != http.StatusOK || !ok || view["level"] != receipt.RPCOnly || view["reason"] != "NOT_SUPPLIED" || out["reportedBy"] != upstream.URL+path {
			t.Errorf("proof lookup for %s: HTTP %d, %v", tx, status, out)
		}
		status, out = call(t, s, "/api/client-receipt", s.URL, ticket, map[string]string{"txId": tx})
		collection, ok := out["proofCollection"].(map[string]any)
		if status != http.StatusOK || !ok || collection["source"] != upstream.URL+path || collection["status"] != "reported" {
			t.Errorf("receipt collector for %s: HTTP %d, %v", tx, status, out)
		}
	}
	unknown := "0x" + strings.Repeat("cd", 32)
	status, out := call(t, s, "/api/lookup-proof", s.URL, ticket, map[string]string{"txId": unknown})
	if status != http.StatusBadRequest || out["error"] != "TARGET_NOT_CONFIGURED" {
		t.Errorf("unpinned lookup: HTTP %d, %v", status, out)
	}
}

func TestLookupProofUpstreamStatus(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		body   string
		code   string
	}{
		{"plain 404", http.StatusNotFound, "not found", "PROOF_NOT_SUPPLIED"},
		{"JSON 429", http.StatusTooManyRequests, `{"error":"rate limit"}`, "RPC_HTTP_ERROR"},
		{"JSON 503", http.StatusServiceUnavailable, `{"error":"unavailable"}`, "RPC_HTTP_ERROR"},
		{"invalid 200", http.StatusOK, "invalid JSON", "INVALID_PROOF_SOURCE_RESPONSE"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet || r.URL.Path != "/txs/"+knownTx+"/pq-finality-proof" {
					t.Errorf("unexpected collector request: %s %s", r.Method, r.URL)
				}
				w.WriteHeader(tc.status)
				_, _ = io.WriteString(w, tc.body)
			}))
			t.Cleanup(upstream.Close)
			_, s := fixture(t, upstream.URL)
			status, out := call(t, s, "/api/lookup-proof", s.URL, pair(t, s), map[string]string{"txId": knownTx})
			var upstreamStatus any
			if tc.status != http.StatusOK {
				upstreamStatus = float64(tc.status)
			}
			if status != http.StatusBadGateway || out["error"] != tc.code || out["upstreamStatus"] != upstreamStatus || out["view"] != nil {
				t.Fatalf("proof lookup: HTTP %d, %v", status, out)
			}
		})
	}
}

func TestLookupProofCollectorBodyRemainsUntrusted(t *testing.T) {
	body := "{\n" +
		`"version":"` + receipt.PQCollectorVersion + `","source":"collector-report","status":"observed",` +
		`"nativeTransactionHash":"` + knownTx + `","executionHeight":"9007199254740993",` +
		`"independentFinality":true,"proofVerification":"claimed"}`
	for _, tc := range []struct{ name, body, reason string }{
		{"report without local trust", body, "NOT_SUPPLIED"},
		{"duplicate field reaches strict verifier", strings.Replace(body, `"status":"observed"`, `"status":"first","status":"observed"`, 1), "BAD_PROOF"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = io.WriteString(w, tc.body)
			}))
			t.Cleanup(upstream.Close)
			_, s := fixture(t, upstream.URL)
			status, out := call(t, s, "/api/lookup-proof", s.URL, pair(t, s), map[string]string{"txId": knownTx})
			view, ok := out["view"].(map[string]any)
			if status != http.StatusOK || !ok || view["level"] != receipt.RPCOnly || view["reason"] != tc.reason ||
				out["reportedBy"] != upstream.URL+"/txs/"+knownTx+"/pq-finality-proof" {
				t.Fatalf("proof lookup: HTTP %d, %v", status, out)
			}
		})
	}
}

func TestLookupProofRevocationSuppressesLateStatus(t *testing.T) {
	h, s := fixture(t, "https://rpc.example")
	started, done, release := make(chan struct{}), make(chan struct{}), make(chan struct{})
	t.Cleanup(func() { close(release) })
	h.client = &http.Client{Transport: lifecycleTransport(func(r *http.Request) (*http.Response, error) {
		close(started)
		select {
		case <-r.Context().Done():
		case <-release:
			return nil, context.Canceled
		}
		return &http.Response{
			StatusCode: http.StatusNotFound,
			Body:       io.NopCloser(strings.NewReader("not found")),
		}, nil
	})}
	ticket := pair(t, s)
	var status int
	var out map[string]any
	go func() {
		defer close(done)
		status, out = call(t, s, "/api/lookup-proof", s.URL, ticket, map[string]string{"txId": knownTx})
	}()
	awaitLifecycle(t, started)
	if code, _ := call(t, s, "/api/revoke", s.URL, ticket, nil); code != http.StatusOK {
		t.Fatalf("revoke: HTTP %d", code)
	}
	awaitLifecycle(t, done)
	if status != http.StatusUnauthorized || out["error"] != "PAIRING_REQUIRED" || out["upstreamStatus"] != nil || out["view"] != nil {
		t.Fatalf("late proof lookup: HTTP %d, %v", status, out)
	}
}
