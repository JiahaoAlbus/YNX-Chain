package aiproduct

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestConversationDeletePersistenceFailure(t *testing.T) {
	for _, afterRename := range []bool{false, true} {
		name := "before-rename"
		if afterRename {
			name = "after-rename"
		}
		t.Run(name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "state.json")
			key := make([]byte, 32)
			s, err := NewStore(path, key)
			if err != nil {
				t.Fatal(err)
			}
			c, err := s.CreateConversation("account", "preserve")
			if err != nil {
				t.Fatal(err)
			}
			if _, err = s.AddMessage("account", c.ID, Message{Role: "user", Content: "original", Status: "complete"}); err != nil {
				t.Fatal(err)
			}
			if _, err = s.AddAttachment("account", c.ID, "note.txt", "text/plain", []byte("original attachment")); err != nil {
				t.Fatal(err)
			}
			beforeAudits := len(s.state.Audits)
			if afterRename {
				s.syncStateDir = func(*os.File) error { return errors.New("private filesystem detail") }
			} else {
				s.path = filepath.Dir(path)
			}
			req := httptest.NewRequest(http.MethodDelete, "/api/conversations/"+c.ID+"?confirm=delete", nil)
			req.SetPathValue("id", c.ID)
			out := httptest.NewRecorder()
			(&Server{store: s}).handleConversationDelete(out, req, ProductSession{Account: "account"})
			if out.Code != http.StatusServiceUnavailable || !strings.Contains(out.Body.String(), "unconfirmed") || strings.Contains(out.Body.String(), "private filesystem detail") {
				t.Fatalf("unexpected response: %d %s", out.Code, out.Body.String())
			}
			s.path, s.syncStateDir = path, nil
			// An unrelated subsequent save must not commit a pre-rename deletion.
			if _, err := s.CreateConversation("account", "unrelated"); err != nil {
				t.Fatal(err)
			}
			reopened, err := NewStore(path, key)
			if err != nil {
				t.Fatal(err)
			}
			_, messages, err := reopened.Conversation("account", c.ID)
			if afterRename {
				if !errors.Is(err, os.ErrNotExist) {
					t.Fatalf("renamed deletion should remain uncertain: %v", err)
				}
			} else {
				if err != nil || len(messages) != 1 || messages[0].Content != "original" {
					t.Fatalf("original message lost: %v", err)
				}
				attachments, err := reopened.Attachments("account", c.ID)
				if err != nil || len(attachments) != 1 {
					t.Fatalf("original attachment lost: %v", err)
				}
				if len(reopened.state.Audits) != beforeAudits+1 {
					t.Fatal("failed delete audit leaked into later save")
				}
			}
		})
	}
}
