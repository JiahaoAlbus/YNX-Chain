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

func TestConversationUpdatePersistenceFailure(t *testing.T) {
	for _, operation := range []string{"rename", "archive"} {
		for _, afterRename := range []bool{false, true} {
			name := operation + "-before-rename"
			if afterRename {
				name = operation + "-after-rename"
			}
			t.Run(name, func(t *testing.T) {
				path := filepath.Join(t.TempDir(), "state.json")
				key := make([]byte, 32)
				s, err := NewStore(path, key)
				if err != nil {
					t.Fatal(err)
				}
				c, err := s.CreateConversation("account", "original")
				if err != nil {
					t.Fatal(err)
				}
				if afterRename {
					s.syncStateDir = func(*os.File) error { return errors.New("private filesystem detail") }
				} else {
					s.path = filepath.Dir(path)
				}
				body := `{"title":"changed"}`
				if operation == "archive" {
					body = `{"archived":true}`
				}
				req := httptest.NewRequest(http.MethodPatch, "/api/conversations/"+c.ID, strings.NewReader(body))
				req.SetPathValue("id", c.ID)
				out := httptest.NewRecorder()
				(&Server{store: s}).handleConversationPatch(out, req, ProductSession{Account: "account"})
				if out.Code != http.StatusServiceUnavailable || !strings.Contains(out.Body.String(), "unconfirmed") || strings.Contains(out.Body.String(), "private filesystem detail") {
					t.Fatalf("unexpected response %d %s", out.Code, out.Body.String())
				}
				s.path, s.syncStateDir = path, nil
				if _, err = s.CreateConversation("account", "unrelated"); err != nil {
					t.Fatal(err)
				}
				reopened, err := NewStore(path, key)
				if err != nil {
					t.Fatal(err)
				}
				got, _, err := reopened.Conversation("account", c.ID)
				if err != nil {
					t.Fatal(err)
				}
				wantTitle := "original"
				if afterRename && operation == "rename" {
					wantTitle = "changed"
				}
				if got.Title != wantTitle || got.Archived != (afterRename && operation == "archive") {
					t.Fatalf("unexpected state: %+v", got)
				}
				wantAudits := 2
				if afterRename {
					wantAudits++
				}
				if len(reopened.state.Audits) != wantAudits {
					t.Fatalf("unexpected audit count %d", len(reopened.state.Audits))
				}
			})
		}
	}
}
