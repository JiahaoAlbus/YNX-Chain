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

func TestConversationCreatePersistenceFailure(t *testing.T) {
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
			if afterRename {
				s.syncStateDir = func(*os.File) error { return errors.New("private filesystem detail") }
			} else {
				s.path = filepath.Dir(path)
			}
			req := httptest.NewRequest(http.MethodPost, "/api/conversations", strings.NewReader(`{"title":"uncertain"}`))
			out := httptest.NewRecorder()
			(&Server{store: s}).handleConversationCreate(out, req, ProductSession{Account: "account"})
			if out.Code != http.StatusServiceUnavailable || !strings.Contains(out.Body.String(), "unconfirmed") || strings.Contains(out.Body.String(), "private filesystem detail") {
				t.Fatalf("unexpected response: %d %s", out.Code, out.Body.String())
			}
			s.path, s.syncStateDir = path, nil
			if _, err := s.CreateConversation("account", "unrelated"); err != nil {
				t.Fatal(err)
			}
			reopened, err := NewStore(path, key)
			if err != nil {
				t.Fatal(err)
			}
			want := 1
			if afterRename {
				want = 2
			}
			if got := len(reopened.ListConversations("account", false)); got != want {
				t.Fatalf("got %d conversations, want %d", got, want)
			}
			if len(reopened.state.Audits) != want {
				t.Fatalf("audit count %d, want %d", len(reopened.state.Audits), want)
			}
		})
	}
}
