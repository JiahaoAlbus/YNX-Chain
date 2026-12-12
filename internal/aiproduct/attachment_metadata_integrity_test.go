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

func TestGenerateRejectsCorruptAttachmentMetadataBeforeProvider(t *testing.T) {
	for _, kind := range []string{"digest", "size", "conversation"} {
		t.Run(kind, func(t *testing.T) {
			var calls atomic.Int32
			gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				http.Error(w, "unexpected request", http.StatusInternalServerError)
			}))
			defer gateway.Close()
			path := filepath.Join(t.TempDir(), "state.json")
			key := make([]byte, 32)
			s, err := NewStore(path, key)
			if err != nil {
				t.Fatal(err)
			}
			c, err := s.CreateConversation("account", "history")
			if err != nil {
				t.Fatal(err)
			}
			a, err := s.AddAttachment("account", c.ID, "note.txt", "text/plain", []byte("original text"))
			if err != nil {
				t.Fatal(err)
			}
			policy := s.Policy("account")
			policy.AllowedContextTypes = []string{"conversation", "selected_files"}
			if _, err = s.SetPolicy("account", policy); err != nil {
				t.Fatal(err)
			}
			s.mu.Lock()
			record := s.state.Attachments[c.ID][0]
			if kind == "digest" {
				record.SHA256 = strings.Repeat("0", 64)
			} else if kind == "size" {
				record.Size++
			} else {
				record.ConversationID = "different-conversation"
			}
			s.state.Attachments[c.ID][0] = record
			err = s.saveLocked()
			s.mu.Unlock()
			if err != nil {
				t.Fatal(err)
			}
			reopened, err := NewStore(path, key)
			if err != nil {
				t.Fatal(err)
			}
			server, err := NewServer(Config{GatewayURL: gateway.URL, GatewayKey: testGatewayKey, ExactWalletCallback: FormalCallback, TrustURL: "https://trust.example/appeals", ProviderName: "fixture", GenerationTimeout: 2 * time.Second, AllowLocalFixtureAuth: true}, reopened, nil)
			if err != nil {
				t.Fatal(err)
			}
			body := `{"generationId":"integrity-test","prompt":"hello","includedContext":["selected_files"],"attachmentIds":["` + a.ID + `"]}`
			req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
			req.SetPathValue("id", c.ID)
			out := httptest.NewRecorder()
			server.handleGenerate(out, req, ProductSession{Account: "account"})
			if out.Code != http.StatusBadRequest || calls.Load() != 0 {
				t.Fatalf("corrupt metadata reached provider: status=%d calls=%d", out.Code, calls.Load())
			}
		})
	}
}
