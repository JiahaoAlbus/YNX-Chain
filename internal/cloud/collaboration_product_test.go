package cloud

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestP04CollaborationSessionProduct(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	for _, product := range []string{"cloud", "docs"} {
		kind := KindFile
		if product == "docs" {
			kind = KindDoc
		}
		obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Product: product, Kind: kind, Name: "PUBLIC.txt", MIME: "text/plain", Content: []byte("PUBLIC")})
		if err != nil {
			t.Fatal(err)
		}
		for _, same := range []bool{false, true} {
			caller := product
			if !same {
				caller = "cloud"
				if product == "cloud" {
					caller = "docs"
				}
			}
			scope := "files.read"
			if caller == "docs" {
				scope = "documents.read"
			}
			for _, op := range []string{"comments", "presence"} {
				r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"label":"PUBLIC"}`))
				r.SetPathValue("id", obj.ID)
				w := httptest.NewRecorder()
				server := NewServer(s)
				session := Session{Account: p04Owner, Product: caller, Scopes: []string{scope}}
				if op == "comments" {
					server.comments(w, r, session)
				} else {
					server.presence(w, r, session)
				}
				want := http.StatusNotFound
				if same {
					want = http.StatusOK
				}
				if w.Code != want {
					t.Errorf("%s %s same=%v: got %d want %d", op, product, same, w.Code, want)
				}
			}
		}
		for _, op := range []string{"comments", "presence"} {
			scope := "files.read"
			if product == "docs" {
				scope = "documents.read"
			}
			r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"label":"PUBLIC"}`))
			r.SetPathValue("id", obj.ID)
			w := httptest.NewRecorder()
			server := NewServer(s)
			session := Session{Account: p04Other, Product: product, Scopes: []string{scope}}
			if op == "comments" {
				server.comments(w, r, session)
			} else {
				server.presence(w, r, session)
			}
			if w.Code != http.StatusForbidden {
				t.Errorf("unauthorized %s %s: %d", op, product, w.Code)
			}
		}
		// The comment writer is a Docs-only route; it must reject a Cloud
		// target before its ordinary document-kind and object permission checks.
		r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"version":1,"body":"PUBLIC"}`))
		r.SetPathValue("id", obj.ID)
		w := httptest.NewRecorder()
		NewServer(s).addComment(w, r, Session{Account: p04Owner, Product: "docs", Scopes: []string{"comments.write"}})
		want := http.StatusNotFound
		if product == "docs" {
			want = http.StatusCreated
		}
		if w.Code != want {
			t.Errorf("comment write %s: got %d want %d", product, w.Code, want)
		}
	}
}

func TestP04ContentWriteSessionProduct(t *testing.T) {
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
	for _, once := range []bool{false, true} {
		for _, object := range []Object{docsObject, cloudObject} {
			r := httptest.NewRequest(http.MethodPut, "/", strings.NewReader("PUBLIC new"))
			r.SetPathValue("id", object.ID)
			r.Header.Set("X-Expected-Revision", "1")
			if once {
				r.Header.Set("Idempotency-Key", "PUBLIC_original_request_123")
				if object.Product == "cloud" {
					r.Header.Set("X-Expected-Revision", "2")
				}
			}
			w := httptest.NewRecorder()
			NewServer(s).putObjectVersion(w, r, Session{Account: p04Owner, Product: "cloud", Scopes: []string{"files.write"}})
			want := http.StatusNotFound
			if object.Product == "cloud" {
				want = http.StatusCreated
			}
			if w.Code != want {
				t.Fatalf("put once=%v product=%s: %d want %d", once, object.Product, w.Code, want)
			}
		}
	}
	for _, object := range []Object{cloudObject, docsObject} {
		r := httptest.NewRequest(http.MethodPut, "/", strings.NewReader(`{"baseVersion":1,"content":"UFVCTElD"}`))
		r.SetPathValue("id", object.ID)
		w := httptest.NewRecorder()
		NewServer(s).saveDocument(w, r, Session{Account: p04Owner, Product: "docs", Scopes: []string{"documents.write"}})
		want := http.StatusNotFound
		if object.Product == "docs" {
			want = http.StatusOK
		}
		if w.Code != want {
			t.Fatalf("save %s: %d want %d", object.Product, w.Code, want)
		}
	}
}
