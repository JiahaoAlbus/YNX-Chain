package cloud

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestP04ObjectMutationSessionProduct(t *testing.T) {
	for _, operation := range []string{"star", "trash", "trash-cas", "trash-once", "restore-trash", "restore-version", "restore-version-cas", "restore-version-once", "delete"} {
		for _, source := range []string{"cloud", "docs"} {
			for _, same := range []bool{false, true} {
				t.Run(operation+"/"+source+map[bool]string{false: "/cross", true: "/same"}[same], func(t *testing.T) {
					s := p04Service(t)
					t.Cleanup(func() { _ = s.Close() })
					kind := KindFile
					if source == "docs" {
						kind = KindDoc
					}
					object, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Product: source, Kind: kind, Name: "PUBLIC.txt", MIME: "text/plain", Content: []byte("PUBLIC")})
					if err != nil {
						t.Fatal(err)
					}
					if operation == "restore-trash" || operation == "delete" {
						object, err = s.SetTrash(p04Owner, object.ID, true)
						if err != nil {
							t.Fatal(err)
						}
					}
					before, err := os.ReadFile(s.cfg.StatePath)
					if err != nil {
						t.Fatal(err)
					}
					product := source
					if !same {
						product = "cloud"
						if source == "cloud" {
							product = "docs"
						}
					}
					scope := "files.write"
					if product == "docs" {
						scope = "documents.write"
					}
					session := Session{Account: p04Owner, Product: product, Scopes: []string{scope}}
					method, body := http.MethodPost, ""
					if operation == "star" {
						body = `{"starred":true}`
					}
					if operation == "delete" {
						method = http.MethodDelete
						body = `{"confirm":"DELETE"}`
					}
					r := httptest.NewRequest(method, "/", strings.NewReader(body))
					r.SetPathValue("id", object.ID)
					r.SetPathValue("version", "1")
					if strings.HasSuffix(operation, "-cas") || strings.HasSuffix(operation, "-once") {
						r.Header.Set("X-Expected-Revision", "1")
					}
					if strings.HasSuffix(operation, "-once") {
						r.Header.Set("Idempotency-Key", "PUBLIC_original_request_123")
					}
					w := httptest.NewRecorder()
					server := NewServer(s)
					switch {
					case operation == "star":
						server.star(w, r, session)
					case strings.HasPrefix(operation, "restore-version"):
						server.restoreVersion(w, r, session)
					case operation == "restore-trash":
						server.restore(w, r, session)
					case operation == "delete":
						server.deleteObject(w, r, session)
					default:
						server.trash(w, r, session)
					}
					if !same {
						if w.Code != http.StatusNotFound {
							t.Fatalf("cross product %s: %d", operation, w.Code)
						}
						after, e := os.ReadFile(s.cfg.StatePath)
						if e != nil || string(before) != string(after) {
							t.Fatalf("cross product mutated snapshot: %v", e)
						}
						return
					}
					want := http.StatusOK
					if operation == "delete" {
						want = http.StatusNoContent
					}
					if w.Code != want {
						t.Fatalf("same product %s: %d %s", operation, w.Code, w.Body.String())
					}
				})
			}
		}
	}
}
