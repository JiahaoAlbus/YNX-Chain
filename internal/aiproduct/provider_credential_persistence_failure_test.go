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

func TestProviderCredentialPersistenceFailure(t *testing.T) {
	for _, operation := range []string{"save", "delete"} {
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
				if _, err = s.SaveProviderCredential("account-a", "example", "model-old", "test-old-key"); err != nil {
					t.Fatal(err)
				}
				if _, err = s.SaveProviderCredential("account-b", "example", "model-b", "test-other-key"); err != nil {
					t.Fatal(err)
				}
				if afterRename {
					s.syncStateDir = func(*os.File) error { return errors.New("private filesystem detail") }
				} else {
					s.path = filepath.Dir(path)
				}
				var req *http.Request
				if operation == "save" {
					req = httptest.NewRequest(http.MethodPut, "/", strings.NewReader(`{"model":"model-new","apiKey":"test-new-key","confirmation":"store-provider-key"}`))
				} else {
					req = httptest.NewRequest(http.MethodDelete, "/?confirm=delete-provider-key", nil)
				}
				req.SetPathValue("provider", "example")
				out := httptest.NewRecorder()
				if operation == "save" {
					(&Server{store: s}).handleSaveProviderCredential(out, req, ProductSession{Account: "account-a"})
				} else {
					(&Server{store: s}).handleDeleteProviderCredential(out, req, ProductSession{Account: "account-a"})
				}
				if out.Code != http.StatusServiceUnavailable || !strings.Contains(out.Body.String(), "unconfirmed") || strings.Contains(out.Body.String(), "private filesystem detail") || strings.Contains(out.Body.String(), "test-new-key") {
					t.Fatalf("unexpected persistence response: %d %s", out.Code, out.Body.String())
				}
				s.path, s.syncStateDir = path, nil
				if _, err = s.CreateConversation("account-b", "unrelated"); err != nil {
					t.Fatal(err)
				}
				reopened, err := NewStore(path, key)
				if err != nil {
					t.Fatal(err)
				}
				meta, actual, err := reopened.providerCredential("account-a", "example")
				if operation == "delete" && afterRename {
					if err == nil {
						t.Fatal("visible deletion was resurrected")
					}
				} else {
					wantModel, wantKey := "model-old", "test-old-key"
					if operation == "save" && afterRename {
						wantModel, wantKey = "model-new", "test-new-key"
					}
					if err != nil || meta.Model != wantModel || actual != wantKey {
						t.Fatal("credential state does not match persistence stage")
					}
				}
				_, other, err := reopened.providerCredential("account-b", "example")
				if err != nil || other != "test-other-key" {
					t.Fatal("other account credential changed")
				}
			})
		}
	}
}
