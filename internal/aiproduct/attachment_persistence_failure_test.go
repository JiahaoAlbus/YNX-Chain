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

func TestAttachmentPersistenceFailure(t *testing.T) {
	for _, operation := range []string{"create", "delete"} {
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
				c, err := s.CreateConversation("account", "history")
				if err != nil {
					t.Fatal(err)
				}
				first, err := s.AddAttachment("account", c.ID, "first.txt", "text/plain", []byte("first"))
				if err != nil {
					t.Fatal(err)
				}
				second, err := s.AddAttachment("account", c.ID, "second.txt", "text/plain", []byte("second"))
				if err != nil {
					t.Fatal(err)
				}
				beforeAudits := len(s.state.Audits)
				if afterRename {
					s.syncStateDir = func(*os.File) error { return errors.New("private filesystem detail") }
				} else {
					s.path = filepath.Dir(path)
				}
				var req *http.Request
				if operation == "create" {
					req = httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"name":"third.txt","mimeType":"text/plain","contentBase64":"dGhpcmQ"}`))
				} else {
					req = httptest.NewRequest(http.MethodDelete, "/", nil)
					req.SetPathValue("attachmentId", first.ID)
				}
				req.SetPathValue("id", c.ID)
				out := httptest.NewRecorder()
				if operation == "create" {
					(&Server{store: s}).handleAttachmentCreate(out, req, ProductSession{Account: "account"})
				} else {
					(&Server{store: s}).handleAttachmentDelete(out, req, ProductSession{Account: "account"})
				}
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
				attachments, err := reopened.Attachments("account", c.ID)
				if err != nil {
					t.Fatal(err)
				}
				want := 2
				if afterRename && operation == "create" {
					want = 3
				}
				if afterRename && operation == "delete" {
					want = 1
				}
				if len(attachments) != want {
					t.Fatalf("got %d attachments, want %d", len(attachments), want)
				}
				if !afterRename && (attachments[0].ID != first.ID || attachments[1].ID != second.ID) {
					t.Fatal("original attachment order or identity lost")
				}
				contexts, err := reopened.AttachmentContexts("account", c.ID, []string{second.ID})
				if err != nil || len(contexts) != 1 || contexts[0].Text != "second" {
					t.Fatal("remaining encrypted attachment changed")
				}
				wantAudits := beforeAudits + 1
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
