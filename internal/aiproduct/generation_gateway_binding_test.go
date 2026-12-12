package aiproduct

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/aigateway"
)

func TestGenerateBindsGatewayHeaderToOriginalStream(t *testing.T) {
	for _, mode := range []string{"matching", "mismatched", "duplicate", "absent"} {
		t.Run(mode, func(t *testing.T) {
			gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/health" {
					_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "model": "test-model", "providerConfigured": true, "upstreamOk": true})
					return
				}
				if r.URL.Path != "/ai/stream" {
					http.NotFound(w, r)
					return
				}
				var input struct {
					Session string `json:"session"`
				}
				if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
					t.Error(err)
					return
				}
				switch mode {
				case "matching":
					w.Header().Set("X-Request-ID", "request-original")
				case "mismatched":
					w.Header().Set("X-Request-ID", "different-request")
				case "duplicate":
					w.Header().Add("X-Request-ID", "request-original")
					w.Header().Add("X-Request-ID", "different-request")
				}
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = fmt.Fprintf(w, "event: metadata\ndata: {\"requestId\":\"request-original\",\"sessionId\":%q}\n\nevent: token\ndata: {\"text\":\"answer\"}\n\nevent: done\ndata: {\"requestId\":\"request-original\"}\n\n", input.Session)
			}))
			defer gateway.Close()
			s, err := NewStore(filepath.Join(t.TempDir(), "state.json"), bytes.Repeat([]byte{9}, 32))
			if err != nil {
				t.Fatal(err)
			}
			c, err := s.CreateConversation("account", "history")
			if err != nil {
				t.Fatal(err)
			}
			server, err := NewServer(Config{GatewayURL: gateway.URL, GatewayKey: testGatewayKey, ExactWalletCallback: FormalCallback, TrustURL: "https://trust.example/appeals", ProviderName: "fixture", GenerationTimeout: 2 * time.Second, AllowLocalFixtureAuth: true}, s, nil)
			if err != nil {
				t.Fatal(err)
			}
			req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"generationId":"test-generation","prompt":"hello","includedContext":["conversation"]}`))
			req.SetPathValue("id", c.ID)
			out := httptest.NewRecorder()
			server.handleGenerate(out, req, ProductSession{Account: "account"})
			_, messages, err := s.Conversation("account", c.ID)
			if err != nil {
				t.Fatal(err)
			}
			if mode == "matching" || mode == "absent" {
				if !strings.Contains(out.Body.String(), "event: done") || len(messages) != 2 {
					t.Fatalf("valid gateway rejected: %s", out.Body.String())
				}
			} else if !strings.Contains(out.Body.String(), "event: error") || strings.Contains(out.Body.String(), "event: done") || strings.Contains(out.Body.String(), "event: token") || len(messages) != 1 {
				t.Fatalf("ambiguous gateway response accepted: %s", out.Body.String())
			}
		})
	}
}

func TestGenerateThroughOriginalGatewaySource(t *testing.T) {
	chain := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/status" {
			http.NotFound(w, r)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"chainId": 6423, "height": 1, "network": "testnet", "nativeCurrencySymbol": "YNXT"})
	}))
	defer chain.Close()
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/chat/completions" || r.Header.Get("X-Request-ID") == "" {
			http.Error(w, "unexpected provider request", http.StatusBadRequest)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]string{"role": "assistant", "content": "gateway source answer"}, "finish_reason": "stop"}}})
	}))
	defer provider.Close()
	service, err := aigateway.New(aigateway.Config{ChainURL: chain.URL, ProviderURL: provider.URL, ProviderAuth: aigateway.ProviderAuthNoneLoopback, Model: "test-model", AccessAPIKey: testGatewayKey, UpstreamKey: "synthetic-upstream-key", AuditLog: filepath.Join(t.TempDir(), "gateway-audit.jsonl")})
	if err != nil {
		t.Fatal(err)
	}
	gateway := httptest.NewServer(aigateway.NewServer(service).Handler())
	defer gateway.Close()
	s, err := NewStore(filepath.Join(t.TempDir(), "state.json"), bytes.Repeat([]byte{9}, 32))
	if err != nil {
		t.Fatal(err)
	}
	c, err := s.CreateConversation("synthetic-account", "history")
	if err != nil {
		t.Fatal(err)
	}
	server, err := NewServer(Config{GatewayURL: gateway.URL, GatewayKey: testGatewayKey, ExactWalletCallback: FormalCallback, TrustURL: "https://trust.example/appeals", ProviderName: "fixture", GenerationTimeout: 2 * time.Second, AllowLocalFixtureAuth: true}, s, nil)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"generationId":"test-generation","prompt":"hello","includedContext":["conversation"]}`))
	req.SetPathValue("id", c.ID)
	out := httptest.NewRecorder()
	server.handleGenerate(out, req, ProductSession{Account: "synthetic-account"})
	_, messages, err := s.Conversation("synthetic-account", c.ID)
	if err != nil || !strings.Contains(out.Body.String(), "event: done") || len(messages) != 2 || messages[1].Content != "gateway source answer" || messages[1].InputMessageID != messages[0].ID || messages[1].RequestID == "" {
		t.Fatalf("source gateway generation failed: status=%d count=%d error=%v body=%s", out.Code, len(messages), err, out.Body.String())
	}
	view, err := s.ObserveGeneration("synthetic-account", c.ID, "test-generation")
	if err != nil || view.State != "OUTPUT_OBSERVED" || view.Output == nil || view.Output.Content != "gateway source answer" || view.Binding != "UNVERIFIED_LOCAL_METADATA" || view.Durability != "NOT_PROVEN" {
		t.Fatalf("source gateway local readback failed: state=%q err=%v", view.State, err)
	}
}
