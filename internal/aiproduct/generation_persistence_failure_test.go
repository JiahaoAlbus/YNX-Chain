package aiproduct

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestGeneratePersistenceUnconfirmed(t *testing.T) {
	for _, failAt := range []int{1, 2} {
		name := "input"
		if failAt == 2 {
			name = "answer"
		}
		t.Run(name, func(t *testing.T) {
			var streamCalls atomic.Int32
			gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/health" {
					_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "model": "test-model", "providerConfigured": true, "upstreamOk": true})
					return
				}
				if r.URL.Path != "/ai/stream" {
					http.NotFound(w, r)
					return
				}
				streamCalls.Add(1)
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = io.WriteString(w, "event: metadata\ndata: {\"requestId\":\"gateway-test\"}\n\nevent: token\ndata: {\"text\":\"answer\"}\n\nevent: done\ndata: {}\n\n")
			}))
			defer gateway.Close()
			path := filepath.Join(t.TempDir(), "state.json")
			key := bytes.Repeat([]byte{9}, 32)
			s, err := NewStore(path, key)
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
			calls := 0
			s.syncStateDir = func(*os.File) error {
				calls++
				if calls == failAt {
					return errors.New("private filesystem detail")
				}
				return nil
			}
			req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"generationId":"test-generation","prompt":"hello","includedContext":["conversation"]}`))
			req.SetPathValue("id", c.ID)
			out := httptest.NewRecorder()
			server.handleGenerate(out, req, ProductSession{Account: "account"})
			if failAt == 1 {
				if out.Code != http.StatusServiceUnavailable || streamCalls.Load() != 0 || !strings.Contains(out.Body.String(), "generation was not started") {
					t.Fatalf("input failure: status=%d calls=%d body=%s", out.Code, streamCalls.Load(), out.Body.String())
				}
			} else if out.Code != http.StatusOK || streamCalls.Load() != 1 || !strings.Contains(out.Body.String(), "persistence could not be confirmed") || !strings.Contains(out.Body.String(), `"retryable":false`) || strings.Contains(out.Body.String(), "event: done") {
				t.Fatalf("answer failure: status=%d calls=%d body=%s", out.Code, streamCalls.Load(), out.Body.String())
			}
			if strings.Contains(out.Body.String(), "private filesystem detail") {
				t.Fatal("internal error leaked")
			}
			s.syncStateDir = nil
			if _, err = s.CreateConversation("account", "unrelated"); err != nil {
				t.Fatal(err)
			}
			reopened, err := NewStore(path, key)
			if err != nil {
				t.Fatal(err)
			}
			_, messages, err := reopened.Conversation("account", c.ID)
			if err != nil {
				t.Fatal(err)
			}
			if len(messages) != failAt {
				t.Fatalf("got %d messages, want %d", len(messages), failAt)
			}
			if failAt == 2 && (messages[1].Content != "answer" || messages[1].InputMessageID != messages[0].ID) {
				t.Fatal("uncertain answer or its original input was lost")
			}
		})
	}
}

func TestGenerateRejectsAmbiguousProviderMetadata(t *testing.T) {
	for name, providerStream := range map[string]string{
		"duplicate":         "event: metadata\ndata: {\"requestId\":\"one\"}\n\nevent: token\ndata: {\"text\":\"partial\"}\n\nevent: metadata\ndata: {\"requestId\":\"two\"}\n\nevent: done\ndata: {}\n\n",
		"late":              "event: token\ndata: {\"text\":\"partial\"}\n\nevent: metadata\ndata: {\"requestId\":\"one\"}\n\nevent: done\ndata: {}\n\n",
		"terminal mismatch": "event: metadata\ndata: {\"requestId\":\"one\"}\n\nevent: token\ndata: {\"text\":\"partial\"}\n\nevent: done\ndata: {\"requestId\":\"two\"}\n\n",
		"terminal null":     "event: metadata\ndata: {\"requestId\":\"one\"}\n\nevent: token\ndata: {\"text\":\"partial\"}\n\nevent: done\ndata: null\n\n",
		"terminal string":   "event: metadata\ndata: {\"requestId\":\"one\"}\n\nevent: token\ndata: {\"text\":\"partial\"}\n\nevent: done\ndata: \"unconfirmed\"\n\n",
	} {
		t.Run(name, func(t *testing.T) {
			gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/health" {
					_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "model": "test-model", "providerConfigured": true, "upstreamOk": true})
					return
				}
				if r.URL.Path != "/ai/stream" {
					http.NotFound(w, r)
					return
				}
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = io.WriteString(w, providerStream)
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
			if !strings.Contains(out.Body.String(), "event: error") || strings.Contains(out.Body.String(), "event: done") || !strings.Contains(out.Body.String(), `"retryable":false`) {
				t.Fatalf("invalid stream reported success: %s", out.Body.String())
			}
			_, messages, err := s.Conversation("account", c.ID)
			if err != nil || len(messages) != 1 || messages[0].Role != "user" {
				t.Fatalf("invalid answer persisted: count=%d err=%v", len(messages), err)
			}
		})
	}
}

func TestGenerateRejectsWrongProviderSession(t *testing.T) {
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/health" {
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "model": "test-model", "providerConfigured": true, "upstreamOk": true})
			return
		}
		if r.URL.Path != "/ai/stream" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "event: metadata\ndata: {\"requestId\":\"one\",\"sessionId\":\"another-conversation\"}\n\nevent: token\ndata: {\"text\":\"answer\"}\n\nevent: done\ndata: {\"requestId\":\"one\"}\n\n")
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
	if !strings.Contains(out.Body.String(), "event: error") || strings.Contains(out.Body.String(), "event: done") || strings.Contains(out.Body.String(), "event: token") {
		t.Fatalf("wrong session accepted: %s", out.Body.String())
	}
	_, messages, err := s.Conversation("account", c.ID)
	if err != nil || len(messages) != 1 || messages[0].Role != "user" {
		t.Fatalf("wrong-session answer persisted: count=%d err=%v", len(messages), err)
	}
}

func TestGenerateGatewayFailureIsNotAutomaticallyRetryable(t *testing.T) {
	for _, mode := range []string{"lost-response", "rate-limit"} {
		t.Run(mode, func(t *testing.T) {
			var calls atomic.Int32
			gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/health" {
					_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "model": "test-model", "providerConfigured": true, "upstreamOk": true})
					return
				}
				if r.URL.Path != "/ai/stream" {
					http.NotFound(w, r)
					return
				}
				calls.Add(1)
				if mode == "rate-limit" {
					http.Error(w, "rate limited", http.StatusTooManyRequests)
					return
				}
				conn, _, err := w.(http.Hijacker).Hijack()
				if err != nil {
					t.Error(err)
					return
				}
				_ = conn.Close()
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
			if calls.Load() != 1 || !strings.Contains(out.Body.String(), "event: error") || !strings.Contains(out.Body.String(), `"retryable":false`) || strings.Contains(out.Body.String(), "event: done") {
				t.Fatalf("gateway failure should not authorize retry: calls=%d body=%s", calls.Load(), out.Body.String())
			}
			_, messages, err := s.Conversation("account", c.ID)
			if err != nil || len(messages) != 1 || messages[0].Role != "user" {
				t.Fatalf("unexpected persisted output: count=%d err=%v", len(messages), err)
			}
		})
	}
}
