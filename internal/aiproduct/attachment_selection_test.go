package aiproduct

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestAttachmentSelectionRejectsDuplicateIDs(t *testing.T) {
	s, err := NewStore(filepath.Join(t.TempDir(), "state.json"), make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	c, err := s.CreateConversation("account", "history")
	if err != nil {
		t.Fatal(err)
	}
	a, err := s.AddAttachment("account", c.ID, "note.txt", "text/plain", []byte("original"))
	if err != nil {
		t.Fatal(err)
	}
	for _, ids := range [][]string{{a.ID, a.ID}, {a.ID, " " + a.ID + " "}} {
		if _, err := s.AttachmentContexts("account", c.ID, ids); err == nil {
			t.Fatalf("duplicate selection accepted: %q", ids)
		}
	}
	contexts, err := s.AttachmentContexts("account", c.ID, []string{" " + a.ID + " "})
	if err != nil || len(contexts) != 1 || contexts[0].Text != "original" {
		t.Fatalf("valid selection failed: %v", err)
	}
}

func TestGenerateRejectsDuplicateAttachmentBeforeProvider(t *testing.T) {
	var providerCalls atomic.Int32
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		providerCalls.Add(1)
		http.Error(w, "unexpected provider request", http.StatusInternalServerError)
	}))
	defer gateway.Close()
	s, err := NewStore(filepath.Join(t.TempDir(), "state.json"), make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	c, err := s.CreateConversation("account", "history")
	if err != nil {
		t.Fatal(err)
	}
	a, err := s.AddAttachment("account", c.ID, "note.txt", "text/plain", []byte("original"))
	if err != nil {
		t.Fatal(err)
	}
	policy := s.Policy("account")
	policy.AllowedContextTypes = []string{"conversation", "selected_files"}
	if _, err = s.SetPolicy("account", policy); err != nil {
		t.Fatal(err)
	}
	server, err := NewServer(Config{GatewayURL: gateway.URL, GatewayKey: testGatewayKey, ExactWalletCallback: FormalCallback, TrustURL: "https://trust.example/appeals", ProviderName: "fixture", GenerationTimeout: 2 * time.Second, AllowLocalFixtureAuth: true}, s, nil)
	if err != nil {
		t.Fatal(err)
	}
	body := `{"generationId":"duplicate-test","prompt":"hello","includedContext":["selected_files"],"attachmentIds":["` + a.ID + `","` + a.ID + `"]}`
	req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
	req.SetPathValue("id", c.ID)
	out := httptest.NewRecorder()
	server.handleGenerate(out, req, ProductSession{Account: "account"})
	if out.Code != http.StatusBadRequest || !strings.Contains(out.Body.String(), "attachment ids must be unique") || providerCalls.Load() != 0 {
		t.Fatalf("status=%d provider calls=%d body=%s", out.Code, providerCalls.Load(), out.Body.String())
	}
}
