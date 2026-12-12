package aiproduct

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestGenerationRejectsNonCanonicalOriginalIDBeforeGateway(t *testing.T) {
	var gatewayCalls atomic.Int32
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gatewayCalls.Add(1)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "model": "test-model", "providerConfigured": true, "upstreamOk": true})
	}))
	defer gateway.Close()
	store, err := NewStore(filepath.Join(t.TempDir(), "state.json"), bytes.Repeat([]byte{9}, 32))
	if err != nil {
		t.Fatal(err)
	}
	conversation, err := store.CreateConversation("account", "history")
	if err != nil {
		t.Fatal(err)
	}
	server, err := NewServer(Config{GatewayURL: gateway.URL, GatewayKey: testGatewayKey, ExactWalletCallback: FormalCallback, TrustURL: "https://trust.example/appeals", ProviderName: "fixture", GenerationTimeout: 2 * time.Second, AllowLocalFixtureAuth: true}, store, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{" original", "original ", strings.Repeat("a", 101)} {
		body, _ := json.Marshal(map[string]any{"generationId": id, "prompt": "hello", "includedContext": []string{"conversation"}})
		req := httptest.NewRequest(http.MethodPost, "/", bytes.NewReader(body))
		req.SetPathValue("id", conversation.ID)
		out := httptest.NewRecorder()
		server.handleGenerate(out, req, ProductSession{Account: "account"})
		if out.Code != http.StatusBadRequest {
			t.Errorf("id %q: status %d, want 400", id, out.Code)
		}
	}
	if gatewayCalls.Load() != 0 {
		t.Fatalf("non-canonical IDs contacted gateway %d times", gatewayCalls.Load())
	}
	_, messages, err := store.Conversation("account", conversation.ID)
	if err != nil || len(messages) != 0 {
		t.Fatalf("invalid IDs changed history: %d messages, %v", len(messages), err)
	}
}

func TestGenerationRejectsAmbiguousOriginalIDBeforeGateway(t *testing.T) {
	var gatewayCalls atomic.Int32
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gatewayCalls.Add(1)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "model": "test-model", "providerConfigured": true, "upstreamOk": true})
	}))
	defer gateway.Close()
	store, err := NewStore(filepath.Join(t.TempDir(), "state.json"), bytes.Repeat([]byte{9}, 32))
	if err != nil {
		t.Fatal(err)
	}
	conversation, err := store.CreateConversation("account", "history")
	if err != nil {
		t.Fatal(err)
	}
	server, err := NewServer(Config{GatewayURL: gateway.URL, GatewayKey: testGatewayKey, ExactWalletCallback: FormalCallback, TrustURL: "https://trust.example/appeals", ProviderName: "fixture", GenerationTimeout: 2 * time.Second, AllowLocalFixtureAuth: true}, store, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, body := range []string{
		`{"generationId":"first","generationId":"second","prompt":"hello","includedContext":["conversation"]}`,
		`{"generationId":"first","GENERATIONID":"second","prompt":"hello","includedContext":["conversation"]}`,
		`{"generationId":"first","generation\u0049d":"second","prompt":"hello","includedContext":["conversation"]}`,
		`{"generationId":"first","prompt":"hello","includedContext":["conversation"],"unexpected":true}`,
	} {
		req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
		req.SetPathValue("id", conversation.ID)
		out := httptest.NewRecorder()
		server.handleGenerate(out, req, ProductSession{Account: "account"})
		if out.Code != http.StatusBadRequest {
			t.Errorf("ambiguous ID: status %d, want 400", out.Code)
		}
	}
	if gatewayCalls.Load() != 0 {
		t.Fatalf("ambiguous IDs contacted gateway %d times", gatewayCalls.Load())
	}
	_, messages, err := store.Conversation("account", conversation.ID)
	if err != nil || len(messages) != 0 {
		t.Fatalf("ambiguous IDs changed history: %d messages, %v", len(messages), err)
	}
}

func TestGenerationOriginalIDDoesNotReplayAfterRestart(t *testing.T) {
	var calls atomic.Int32
	var healthCalls atomic.Int32
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/health" {
			healthCalls.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "model": "test-model", "providerConfigured": true, "upstreamOk": true})
			return
		}
		if r.URL.Path != "/ai/stream" {
			http.NotFound(w, r)
			return
		}
		calls.Add(1)
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = fmt.Fprint(w, "event: metadata\ndata: {\"requestId\":\"gateway-original\"}\n\nevent: token\ndata: {\"text\":\"answer\"}\n\nevent: done\ndata: {}\n\n")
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
	makeServer := func(store *Store) *Server {
		server, err := NewServer(Config{GatewayURL: gateway.URL, GatewayKey: testGatewayKey, ExactWalletCallback: FormalCallback, TrustURL: "https://trust.example/appeals", ProviderName: "fixture", GenerationTimeout: 2 * time.Second, AllowLocalFixtureAuth: true}, store, nil)
		if err != nil {
			t.Fatal(err)
		}
		return server
	}
	request := func(server *Server, id string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"generationId":"`+id+`","prompt":"hello","includedContext":["conversation"]}`))
		req.SetPathValue("id", c.ID)
		out := httptest.NewRecorder()
		server.handleGenerate(out, req, ProductSession{Account: "account"})
		return out
	}
	first := request(makeServer(s), "original-generation")
	if !strings.Contains(first.Body.String(), "event: done") || calls.Load() != 1 {
		t.Fatalf("first generation failed: %d calls=%d", first.Code, calls.Load())
	}
	reopened, err := NewStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	duplicate := request(makeServer(reopened), "original-generation")
	if duplicate.Code != http.StatusConflict || calls.Load() != 1 || healthCalls.Load() != 1 {
		t.Fatalf("original generation was replayed: status=%d calls=%d health=%d", duplicate.Code, calls.Load(), healthCalls.Load())
	}
	_, messages, err := reopened.Conversation("account", c.ID)
	if err != nil || len(messages) != 2 {
		t.Fatalf("unexpected original history count=%d err=%v", len(messages), err)
	}
	if messages[0].GenerationID != "original-generation" || messages[1].GenerationID != "original-generation" || messages[1].InputMessageID != messages[0].ID {
		t.Fatal("saved output lost its original generation association")
	}
	branch, err := reopened.BranchConversation("account", c.ID, "", "branch")
	if err != nil {
		t.Fatal(err)
	}
	_, copied, err := reopened.Conversation("account", branch.ID)
	if err != nil || len(copied) != 2 || copied[0].GenerationID != "" || copied[1].GenerationID != "" {
		t.Fatal("branch falsely claimed original generation association")
	}
}

func TestGenerationOriginalIDSurvivesUnconfirmedInputSave(t *testing.T) {
	var healthCalls, streamCalls atomic.Int32
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/health" {
			healthCalls.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "model": "test-model", "providerConfigured": true, "upstreamOk": true})
			return
		}
		streamCalls.Add(1)
		http.Error(w, "unexpected model request", http.StatusInternalServerError)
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
	makeServer := func(store *Store) *Server {
		server, err := NewServer(Config{GatewayURL: gateway.URL, GatewayKey: testGatewayKey, ExactWalletCallback: FormalCallback, TrustURL: "https://trust.example/appeals", ProviderName: "fixture", GenerationTimeout: 2 * time.Second, AllowLocalFixtureAuth: true}, store, nil)
		if err != nil {
			t.Fatal(err)
		}
		return server
	}
	request := func(server *Server) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"generationId":"original-generation","prompt":"hello","includedContext":["conversation"]}`))
		req.SetPathValue("id", c.ID)
		out := httptest.NewRecorder()
		server.handleGenerate(out, req, ProductSession{Account: "account"})
		return out
	}
	s.syncStateDir = func(*os.File) error { return errors.New("synthetic directory sync failure") }
	first := request(makeServer(s))
	if first.Code != http.StatusServiceUnavailable || streamCalls.Load() != 0 {
		t.Fatalf("expected unconfirmed input before model: status=%d", first.Code)
	}
	reopened, err := NewStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	duplicate := request(makeServer(reopened))
	if duplicate.Code != http.StatusConflict || streamCalls.Load() != 0 || healthCalls.Load() != 1 {
		t.Fatalf("unconfirmed input retried: status=%d health=%d stream=%d", duplicate.Code, healthCalls.Load(), streamCalls.Load())
	}
	_, messages, err := reopened.Conversation("account", c.ID)
	if err != nil || len(messages) != 1 || messages[0].GenerationID != "original-generation" {
		t.Fatal("unconfirmed original input association lost")
	}
}

func TestGenerationOriginalIDAtomicAcrossSharedStore(t *testing.T) {
	s, err := NewStore(filepath.Join(t.TempDir(), "state.json"), bytes.Repeat([]byte{9}, 32))
	if err != nil {
		t.Fatal(err)
	}
	c, err := s.CreateConversation("account", "history")
	if err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	results := make(chan error, 2)
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			_, err := s.AddMessage("account", c.ID, Message{Role: "user", Content: "hello", GenerationID: "same-original"})
			results <- err
		}()
	}
	close(start)
	wg.Wait()
	close(results)
	success, conflict := 0, 0
	for err := range results {
		if err == nil {
			success++
		} else if errors.Is(err, errGenerationAlreadyRecorded) {
			conflict++
		} else {
			t.Fatalf("unexpected error: %v", err)
		}
	}
	if success != 1 || conflict != 1 {
		t.Fatalf("expected one input and one conflict: success=%d conflict=%d", success, conflict)
	}
}

func TestGenerationOriginalIDScopedToAccount(t *testing.T) {
	s, err := NewStore(filepath.Join(t.TempDir(), "state.json"), bytes.Repeat([]byte{9}, 32))
	if err != nil {
		t.Fatal(err)
	}
	a, err := s.CreateConversation("account-a", "first")
	if err != nil {
		t.Fatal(err)
	}
	b, err := s.CreateConversation("account-a", "second")
	if err != nil {
		t.Fatal(err)
	}
	c, err := s.CreateConversation("account-b", "other")
	if err != nil {
		t.Fatal(err)
	}
	m := Message{Role: "user", Content: "hello", GenerationID: "same-original"}
	if _, err = s.AddMessage("account-a", a.ID, m); err != nil {
		t.Fatal(err)
	}
	if _, err = s.AddMessage("account-a", b.ID, m); !errors.Is(err, errGenerationAlreadyRecorded) {
		t.Fatalf("same account replay accepted: %v", err)
	}
	if _, err = s.AddMessage("account-b", c.ID, m); err != nil {
		t.Fatalf("other account blocked: %v", err)
	}
}
