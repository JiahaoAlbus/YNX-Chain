package cloud

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestP04SharingSessionProduct(t *testing.T) {
	for _, operation := range []string{"grant", "list-grants", "revoke-grant", "create-link", "list-links", "revoke-link", "original-create", "original-cancel"} {
		for _, source := range []string{"cloud", "docs"} {
			for _, same := range []bool{false, true} {
				product := source
				if !same {
					product = "cloud"
					if source == "cloud" {
						product = "docs"
					}
				}
				if strings.HasPrefix(operation, "original-") && product != "cloud" {
					continue
				}
				t.Run(operation+"/"+source+map[bool]string{false: "/cross", true: "/same"}[same], func(t *testing.T) {
					s := p04Service(t)
					t.Cleanup(func() { _ = s.Close() })
					kind := KindFile
					if source == "docs" {
						kind = KindDoc
					}
					obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Product: source, Kind: kind, Name: "PUBLIC.txt", MIME: "text/plain", Content: []byte("PUBLIC")})
					if err != nil {
						t.Fatal(err)
					}
					grant, err := s.Grant(p04Owner, obj.ID, p04Other, "viewer", nil)
					if err != nil {
						t.Fatal(err)
					}
					expires := time.Now().UTC().Add(time.Hour).Truncate(time.Millisecond)
					link, _, err := s.CreateLink(p04Owner, obj.ID, "viewer", expires)
					if err != nil {
						t.Fatal(err)
					}
					before, err := os.ReadFile(s.cfg.StatePath)
					if err != nil {
						t.Fatal(err)
					}
					method, body := http.MethodGet, ""
					switch operation {
					case "grant":
						method = http.MethodPost
						body = fmt.Sprintf(`{"principal":%q,"role":"viewer"}`, p04Other)
					case "revoke-grant", "revoke-link":
						method = http.MethodDelete
					case "create-link":
						method = http.MethodPost
						body = fmt.Sprintf(`{"role":"viewer","expiresAt":%q}`, expires.Format(time.RFC3339Nano))
					case "original-create", "original-cancel":
						method = http.MethodPost
						body = fmt.Sprintf(`{"role":"viewer","expiresAt":%q,"tokenSHA256":%q}`, expires.Format(time.RFC3339Nano), hashBytes([]byte("PUBLIC")))
					}
					r := httptest.NewRequest(method, "/", strings.NewReader(body))
					r.SetPathValue("id", obj.ID)
					r.SetPathValue("grant", grant.ID)
					r.SetPathValue("link", link.ID)
					r.SetPathValue("request", "PUBLIC_original_request_123")
					if strings.HasPrefix(operation, "original-") {
						r.Header.Set("X-Expected-Revision", "1")
					}
					scope := "permissions.manage"
					if product == "docs" {
						scope = "sharing.manage"
					}
					session := Session{Account: p04Owner, Product: product, Scopes: []string{scope}}
					w := httptest.NewRecorder()
					server := NewServer(s)
					switch operation {
					case "grant":
						server.grant(w, r, session)
					case "list-grants":
						server.grants(w, r, session)
					case "revoke-grant":
						server.revokeGrant(w, r, session)
					case "create-link":
						server.createLink(w, r, session)
					case "list-links":
						server.links(w, r, session)
					case "revoke-link":
						server.revokeLink(w, r, session)
					case "original-create":
						server.createOriginalLink(w, r, session)
					case "original-cancel":
						server.cancelOriginalLink(w, r, session)
					}
					if !same {
						if w.Code != http.StatusNotFound {
							t.Fatalf("cross product %s: %d", operation, w.Code)
						}
						after, e := os.ReadFile(s.cfg.StatePath)
						if e != nil || string(after) != string(before) {
							t.Fatalf("cross product changed state: %v", e)
						}
						return
					}
					want := http.StatusOK
					if operation == "grant" || operation == "create-link" {
						want = http.StatusCreated
					}
					if w.Code != want {
						t.Fatalf("same product %s: %d %s", operation, w.Code, w.Body.String())
					}
				})
			}
		}
	}
}

func TestP04OriginalAccessSessionProduct(t *testing.T) {
	for _, once := range []bool{false, true} {
		for _, product := range []string{"cloud", "docs"} {
			t.Run(fmt.Sprintf("once=%v/object=%s", once, product), func(t *testing.T) {
				s := p04Service(t)
				t.Cleanup(func() { _ = s.Close() })
				kind := KindFile
				if product == "docs" {
					kind = KindDoc
				}
				obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Product: product, Kind: kind, Name: "PUBLIC.txt", MIME: "text/plain", Content: []byte("PUBLIC")})
				if err != nil {
					t.Fatal(err)
				}
				before, err := os.ReadFile(s.cfg.StatePath)
				if err != nil {
					t.Fatal(err)
				}
				r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"allow":true}`))
				r.SetPathValue("id", obj.ID)
				r.SetPathValue("target", p04Other)
				r.Header.Set("X-Expected-Revision", "1")
				if once {
					r.Header.Set("Idempotency-Key", "PUBLIC_original_request_123")
				}
				w := httptest.NewRecorder()
				NewServer(s).setShareAccess(w, r, Session{Account: p04Owner, Product: "cloud", Scopes: []string{"permissions.manage"}})
				if product == "docs" {
					if w.Code != http.StatusNotFound {
						t.Fatalf("cross product access: %d", w.Code)
					}
					after, e := os.ReadFile(s.cfg.StatePath)
					if e != nil || string(after) != string(before) {
						t.Fatalf("cross product changed snapshot: %v", e)
					}
				} else if w.Code != http.StatusOK {
					t.Fatalf("same product access: %d %s", w.Code, w.Body.String())
				}
			})
		}
	}
}

// A Docs session cannot use Cloud-only original operation routes even if its
// scope DATA contains a Cloud scope; the original service snapshot stays put.
func TestP04OriginalSharingDocsSessionCannotEnterCloud(t *testing.T) {
	s := p04Service(t)
	defer s.Close()
	obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Product: "cloud", Kind: KindFile, Name: "PUBLIC.txt", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	g, err := s.Grant(p04Owner, obj.ID, p04Other, "viewer", nil)
	if err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(s.cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	for _, operation := range []string{"access", "access-once", "link-create", "link-cancel", "grant-revoke-put", "grant-revoke-get"} {
		t.Run(operation, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"allow":true}`))
			r.SetPathValue("id", obj.ID)
			r.SetPathValue("target", p04Other)
			r.SetPathValue("grant", g.ID)
			r.SetPathValue("request", "PUBLIC_original_request_123")
			r.Header.Set("X-Expected-Revision", "1")
			r.Header.Set("Idempotency-Key", "PUBLIC_original_request_123")
			session := Session{Account: p04Owner, Product: "docs", Scopes: []string{"sharing.manage", "permissions.manage"}}
			w := httptest.NewRecorder()
			server := NewServer(s)
			switch operation {
			case "access", "access-once":
				if operation == "access" {
					r.Header.Del("Idempotency-Key")
				}
				server.setShareAccess(w, r, session)
			case "link-create":
				server.createOriginalLink(w, r, session)
			case "link-cancel":
				server.cancelOriginalLink(w, r, session)
			case "grant-revoke-put":
				r.Method = http.MethodPut
				server.originalGrantRevoke(w, r, session)
			case "grant-revoke-get":
				r.Method = http.MethodGet
				server.originalGrantRevoke(w, r, session)
			}
			if w.Code != http.StatusForbidden {
				t.Fatalf("%s: got %d", operation, w.Code)
			}
			after, e := os.ReadFile(s.cfg.StatePath)
			if e != nil || string(before) != string(after) {
				t.Fatalf("snapshot changed: %v", e)
			}
		})
	}
}
