package cloud

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestP04AccessRequestsBoundToSessionProduct(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	cloudObject, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Product: "cloud", Kind: KindFile, Name: "PUBLIC.txt", MIME: "text/plain", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	docsObject, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Product: "docs", Kind: KindDoc, Name: "PUBLIC-doc.txt", MIME: "text/plain", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	server := NewServer(s)
	beforeState, err := os.ReadFile(s.cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	request := func(product, id string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"role":"viewer","message":"PUBLIC"}`))
		r.SetPathValue("id", id)
		w := httptest.NewRecorder()
		scope := "files.read"
		if product == "docs" {
			scope = "documents.read"
		}
		server.requestAccess(w, r, Session{Account: p04Other, Product: product, Scopes: []string{scope}})
		return w
	}
	for _, tc := range []struct{ product, id string }{{"cloud", docsObject.ID}, {"docs", cloudObject.ID}} {
		before := len(s.state.AccessRequests)
		if w := request(tc.product, tc.id); w.Code != http.StatusNotFound {
			t.Fatalf("cross-product request accepted: %s %d", tc.product, w.Code)
		}
		if len(s.state.AccessRequests) != before {
			t.Fatal("cross-product request persisted")
		}
	}
	if after, err := os.ReadFile(s.cfg.StatePath); err != nil || string(after) != string(beforeState) {
		t.Fatalf("cross-product request changed persistent state: %v", err)
	}
	if w := request("", cloudObject.ID); w.Code != http.StatusForbidden {
		t.Fatalf("missing session product: %d", w.Code)
	}
	for _, tc := range []struct{ product, id string }{{"cloud", cloudObject.ID}, {"docs", docsObject.ID}} {
		if w := request(tc.product, tc.id); w.Code != http.StatusCreated {
			t.Fatalf("same-product request: %s %d %s", tc.product, w.Code, w.Body.String())
		}
	}
	for _, tc := range []struct {
		product, id string
		want        int
	}{{"cloud", docsObject.ID, http.StatusNotFound}, {"docs", cloudObject.ID, http.StatusNotFound}, {"", cloudObject.ID, http.StatusForbidden}, {"cloud", cloudObject.ID, http.StatusOK}, {"docs", docsObject.ID, http.StatusOK}} {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.SetPathValue("id", tc.id)
		w := httptest.NewRecorder()
		scope := "permissions.manage"
		if tc.product == "docs" {
			scope = "sharing.manage"
		}
		server.accessRequests(w, r, Session{Account: p04Owner, Product: tc.product, Scopes: []string{scope}})
		if w.Code != tc.want {
			t.Fatalf("access list product %s: got %d want %d", tc.product, w.Code, tc.want)
		}
	}
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.SetPathValue("id", cloudObject.ID)
	w := httptest.NewRecorder()
	server.accessRequests(w, r, Session{Account: p04Other, Product: "cloud", Scopes: []string{"permissions.manage"}})
	if w.Code != http.StatusForbidden {
		t.Fatalf("non-owner listed requests: %d", w.Code)
	}
}

func TestP04ObjectReadsBoundToSessionProduct(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	cloudObject, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Product: "cloud", Kind: KindFile, Name: "PUBLIC.txt", MIME: "text/plain", Content: []byte("PUBLIC cloud")})
	if err != nil {
		t.Fatal(err)
	}
	docsObject, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Product: "docs", Kind: KindDoc, Name: "PUBLIC-doc.txt", MIME: "text/plain", Content: []byte("PUBLIC docs")})
	if err != nil {
		t.Fatal(err)
	}
	server := NewServer(s)
	for _, tc := range []struct {
		product, id string
		want        int
	}{{"cloud", docsObject.ID, http.StatusNotFound}, {"docs", cloudObject.ID, http.StatusNotFound}, {"", cloudObject.ID, http.StatusForbidden}, {"cloud", cloudObject.ID, http.StatusOK}, {"docs", docsObject.ID, http.StatusOK}} {
		scope := "files.read"
		if tc.product == "docs" {
			scope = "documents.read"
		}
		session := Session{Account: p04Owner, Product: tc.product, Scopes: []string{scope}}
		for _, kind := range []string{"metadata", "content", "versions"} {
			r := httptest.NewRequest(http.MethodGet, "/", nil)
			r.SetPathValue("id", tc.id)
			w := httptest.NewRecorder()
			switch kind {
			case "metadata":
				server.get(w, r, session)
			case "content":
				server.content(w, r, session)
			case "versions":
				server.versions(w, r, session)
			}
			if w.Code != tc.want {
				t.Fatalf("%s %s: got %d want %d", tc.product, kind, w.Code, tc.want)
			}
			if tc.want != http.StatusOK && strings.Contains(w.Body.String(), "PUBLIC") {
				t.Fatalf("%s disclosed other product content", kind)
			}
		}
	}
	for _, kind := range []string{"metadata", "content", "versions"} {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.SetPathValue("id", cloudObject.ID)
		w := httptest.NewRecorder()
		session := Session{Account: p04Other, Product: "cloud", Scopes: []string{"files.read"}}
		switch kind {
		case "metadata":
			server.get(w, r, session)
		case "content":
			server.content(w, r, session)
		case "versions":
			server.versions(w, r, session)
		}
		if w.Code != http.StatusForbidden {
			t.Fatalf("%s bypassed object authorization: %d", kind, w.Code)
		}
	}
	if _, err = s.Get(p04Owner, docsObject.ID); err != nil {
		t.Fatalf("legacy direct caller contract: %v", err)
	}
}
