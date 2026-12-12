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

func TestDeleteAccountPersistenceFailure(t *testing.T) {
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
			c, err := s.CreateConversation("account-a", "history")
			if err != nil {
				t.Fatal(err)
			}
			if _, err = s.AddMessage("account-a", c.ID, Message{Role: "user", Content: "original"}); err != nil {
				t.Fatal(err)
			}
			if _, err = s.AddAttachment("account-a", c.ID, "note.txt", "text/plain", []byte("attachment")); err != nil {
				t.Fatal(err)
			}
			s.mu.Lock()
			s.state.Sessions["session-a"] = ProductSession{ID: "session-a", Account: "account-a", Status: "active"}
			s.state.Sessions["session-b"] = ProductSession{ID: "session-b", Account: "account-b", Status: "active"}
			err = s.saveLocked()
			s.mu.Unlock()
			if err != nil {
				t.Fatal(err)
			}
			other, err := s.CreateConversation("account-b", "other")
			if err != nil {
				t.Fatal(err)
			}
			beforeAudits := len(s.state.Audits)
			if afterRename {
				s.syncStateDir = func(*os.File) error { return errors.New("private filesystem detail") }
			} else {
				s.path = filepath.Dir(path)
			}
			req := httptest.NewRequest(http.MethodDelete, "/api/privacy/data?confirm=delete-all", nil)
			out := httptest.NewRecorder()
			(&Server{store: s}).handleDataDelete(out, req, ProductSession{Account: "account-a"})
			if out.Code != http.StatusServiceUnavailable || !strings.Contains(out.Body.String(), "unconfirmed") || strings.Contains(out.Body.String(), "private filesystem detail") {
				t.Fatalf("unexpected response %d %s", out.Code, out.Body.String())
			}
			s.path, s.syncStateDir = path, nil
			if _, err = s.CreateConversation("account-b", "unrelated"); err != nil {
				t.Fatal(err)
			}
			reopened, err := NewStore(path, key)
			if err != nil {
				t.Fatal(err)
			}
			_, messages, err := reopened.Conversation("account-a", c.ID)
			if afterRename {
				if !errors.Is(err, os.ErrNotExist) {
					t.Fatalf("expected visible deletion, got %v", err)
				}
			} else if err != nil || len(messages) != 1 || messages[0].Content != "original" {
				t.Fatalf("failed deletion damaged original: %v", err)
			}
			if !afterRename {
				attachments, err := reopened.Attachments("account-a", c.ID)
				if err != nil || len(attachments) != 1 {
					t.Fatalf("attachment lost: %v", err)
				}
			}
			wantStatus := "active"
			if afterRename {
				wantStatus = "revoked"
			}
			if reopened.state.Sessions["session-a"].Status != wantStatus || reopened.state.Sessions["session-b"].Status != "active" {
				t.Fatal("session state was not preserved")
			}
			if _, _, err = reopened.Conversation("account-b", other.ID); err != nil {
				t.Fatalf("other account affected: %v", err)
			}
			want := beforeAudits + 1
			if afterRename {
				want++
			}
			if len(reopened.state.Audits) != want {
				t.Fatalf("audit count %d want %d", len(reopened.state.Audits), want)
			}
		})
	}
}
