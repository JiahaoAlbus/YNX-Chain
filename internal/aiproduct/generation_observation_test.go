package aiproduct

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestGenerationObservationIsReadOnlyAndScoped(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	key := bytes.Repeat([]byte{9}, 32)
	s, err := NewStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	c, err := s.CreateConversation("account-a", "history")
	if err != nil {
		t.Fatal(err)
	}
	input, err := s.AddMessage("account-a", c.ID, Message{Role: "user", Content: "private input", GenerationID: "original-generation"})
	if err != nil {
		t.Fatal(err)
	}
	request := func(store *Store, account, id, query string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/api/conversations/"+id+"/generation-observation?"+query, nil)
		req.SetPathValue("id", id)
		out := httptest.NewRecorder()
		(&Server{store: store}).handleGenerationObservation(out, req, ProductSession{Account: account})
		return out
	}
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	epoch := s.authorityEpoch.Load()
	first := request(s, "account-a", c.ID, "generationId=original-generation")
	var firstView GenerationObservation
	if first.Code != http.StatusOK || json.Unmarshal(first.Body.Bytes(), &firstView) != nil || firstView.State != "INPUT_OBSERVED_OUTCOME_UNCONFIRMED" || firstView.Output != nil || firstView.InputMessageID != input.ID || firstView.Scope != "LOCAL_HISTORY_ONLY" || firstView.Binding != "UNVERIFIED_LOCAL_METADATA" || firstView.Durability != "NOT_PROVEN" {
		t.Fatalf("input observation invalid: %d %s", first.Code, first.Body.String())
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(before, after) || epoch != s.authorityEpoch.Load() {
		t.Fatal("observation changed persistent state or authority epoch")
	}
	if foreign := request(s, "account-b", c.ID, "generationId=original-generation"); foreign.Code != http.StatusNotFound || strings.Contains(foreign.Body.String(), "private input") {
		t.Fatal("foreign account observed history")
	}
	if missing := request(s, "account-a", c.ID, "generationId=unknown"); missing.Code != http.StatusNotFound || !strings.Contains(missing.Body.String(), "outcome remains unconfirmed") {
		t.Fatal("missing history falsely resolved outcome")
	}
	if duplicate := request(s, "account-a", c.ID, "generationId=one&generationId=two"); duplicate.Code != http.StatusBadRequest {
		t.Fatal("ambiguous query accepted")
	}
	_, err = s.AddMessage("account-a", c.ID, Message{Role: "assistant", Status: "complete", Content: "stored answer", GenerationID: "original-generation", InputMessageID: input.ID})
	if err != nil {
		t.Fatal(err)
	}
	reopened, err := NewStore(path, key)
	if err != nil {
		t.Fatal(err)
	}
	observed := request(reopened, "account-a", c.ID, "generationId=original-generation")
	var view GenerationObservation
	if observed.Code != http.StatusOK || json.Unmarshal(observed.Body.Bytes(), &view) != nil || view.State != "OUTPUT_OBSERVED" || view.Output == nil || view.Output.Content != "stored answer" || !view.ContentMayBePolicyPlaceholder || view.Durability != "NOT_PROVEN" {
		t.Fatalf("output observation invalid: %d %s", observed.Code, observed.Body.String())
	}
	if observed.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("observation not marked no-store")
	}
	reopened.mu.Lock()
	items := reopened.state.Messages[c.ID]
	items[1].InputMessageID = "wrong-input"
	reopened.state.Messages[c.ID] = items
	reopened.mu.Unlock()
	if ambiguous := request(reopened, "account-a", c.ID, "generationId=original-generation"); ambiguous.Code != http.StatusConflict {
		t.Fatalf("mismatched link guessed: %d", ambiguous.Code)
	}
}

func TestGenerationObservationRouteRequiresSession(t *testing.T) {
	s, err := NewStore(filepath.Join(t.TempDir(), "state.json"), make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	server, err := NewServer(Config{GatewayURL: "http://127.0.0.1:1", GatewayKey: testGatewayKey, ExactWalletCallback: FormalCallback, TrustURL: "https://trust.example/appeals", ProviderName: "fixture", GenerationTimeout: time.Second, AllowLocalFixtureAuth: true}, s, nil)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/conversations/example/generation-observation?generationId=original", nil)
	out := httptest.NewRecorder()
	server.Handler().ServeHTTP(out, req)
	if out.Code != http.StatusUnauthorized {
		t.Fatalf("missing session was accepted: %d", out.Code)
	}
}

func TestGenerationObservationDistinguishesPolicyPlaceholder(t *testing.T) {
	s, err := NewStore(filepath.Join(t.TempDir(), "state.json"), make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	c, err := s.CreateConversation("account", "history")
	if err != nil {
		t.Fatal(err)
	}
	p := s.Policy("account")
	p.SaveEncryptedBody = false
	if _, err = s.SetPolicy("account", p); err != nil {
		t.Fatal(err)
	}
	in, err := s.AddMessage("account", c.ID, Message{Role: "user", Content: "prompt", GenerationID: "original"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.AddMessage("account", c.ID, Message{Role: "assistant", Status: "complete", Content: "answer", GenerationID: "original", InputMessageID: in.ID}); err != nil {
		t.Fatal(err)
	}
	view, err := s.ObserveGeneration("account", c.ID, "original")
	if err != nil || view.Output == nil || view.Output.Content != "[content not retained by data policy]" || !view.ContentMayBePolicyPlaceholder || view.Binding != "UNVERIFIED_LOCAL_METADATA" {
		t.Fatal("policy placeholder was presented without its limitation")
	}
}
