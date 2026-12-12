package cloud

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func TestP04UploadHandlersRejectOtherProduct(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	server := NewServer(s)
	before, err := os.ReadFile(s.cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	session := Session{Account: p04Owner, Product: "docs", Scopes: []string{"files.write"}}
	for name, handler := range map[string]func(http.ResponseWriter, *http.Request, Session){"multipart-init": server.initiateMultipart, "multipart-get": server.getMultipart, "multipart-put": server.putMultipartPart, "multipart-complete": server.completeMultipart, "multipart-cancel": server.cancelMultipart, "direct-init": server.initiateDirectUpload, "direct-get": server.getDirectUpload, "direct-complete": server.completeDirectUpload, "direct-cancel": server.cancelDirectUpload, "direct-original": server.getDirectInitiation, "version-put": server.putObjectVersion, "share-access": server.setShareAccess, "link-original": server.createOriginalLink, "link-cancel": server.cancelOriginalLink} {
		r := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{}`))
		r.SetPathValue("id", "PUBLIC")
		r.SetPathValue("upload", "PUBLIC")
		r.SetPathValue("part", "1")
		r.SetPathValue("request", "PUBLIC_original_request_123")
		w := httptest.NewRecorder()
		handler(w, r, session)
		if w.Code != http.StatusForbidden {
			t.Errorf("%s: got %d", name, w.Code)
		}
	}
	if after, err := os.ReadFile(s.cfg.StatePath); err != nil || string(after) != string(before) {
		t.Fatalf("wrong-product handler wrote state: %v", err)
	}
}

func TestP04MultipartCloudSessionHTTP(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	server := NewServer(s)
	session := Session{Account: p04Owner, Product: "cloud", Scopes: []string{"files.write"}}
	body := []byte("PUBLIC multipart")
	payload, err := json.Marshal(map[string]any{"name": "public.txt", "expectedSize": len(body), "expectedHash": hashBytes(body)})
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	server.initiateMultipart(w, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(string(payload))), session)
	var upload MultipartUpload
	if w.Code != http.StatusCreated || json.Unmarshal(w.Body.Bytes(), &upload) != nil || upload.ID == "" || upload.Product != "cloud" {
		t.Fatalf("initiate: %d %s", w.Code, w.Body.String())
	}
	r := httptest.NewRequest(http.MethodPut, "/", strings.NewReader(string(body)))
	r.SetPathValue("upload", upload.ID)
	r.SetPathValue("part", "1")
	r.Header.Set("X-Content-SHA256", hashBytes(body))
	w = httptest.NewRecorder()
	server.putMultipartPart(w, r, session)
	if w.Code != http.StatusOK {
		t.Fatalf("part: %d %s", w.Code, w.Body.String())
	}
	r = httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"parts":[1]}`))
	r.SetPathValue("upload", upload.ID)
	w = httptest.NewRecorder()
	server.completeMultipart(w, r, session)
	var object Object
	if w.Code != http.StatusCreated || json.Unmarshal(w.Body.Bytes(), &object) != nil || object.Product != "cloud" || object.Hash != hashBytes(body) {
		t.Fatalf("complete: %d %s", w.Code, w.Body.String())
	}
}

func TestP04ListAndOriginalQuerySessionProduct(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	server := NewServer(s)
	cloud, err := s.CreateObjectOnce(context.Background(), p04Owner, "PUBLIC_CLOUD_REQUEST_00001", CreateObjectRequest{Product: "cloud", Kind: KindFile, Name: "CLOUD.txt", MIME: "text/plain", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	docs, err := s.CreateObjectOnce(context.Background(), p04Owner, "PUBLIC_DOCS_REQUEST_000001", CreateObjectRequest{Product: "docs", Kind: KindDoc, Name: "DOCS.txt", MIME: "text/plain", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	for _, product := range []string{"cloud", "docs"} {
		read, write := "files.read", "files.write"
		expected, request, other := cloud.ID, "PUBLIC_CLOUD_REQUEST_00001", "PUBLIC_DOCS_REQUEST_000001"
		if product == "docs" {
			read, write = "documents.read", "documents.write"
			expected, request, other = docs.ID, other, request
		}
		session := Session{Account: p04Owner, Product: product, Scopes: []string{read, write}}
		w := httptest.NewRecorder()
		server.list(w, httptest.NewRequest(http.MethodGet, "/", nil), session)
		var page ObjectPage
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &page) != nil || len(page.Items) != 1 || page.Items[0].ID != expected {
			t.Fatalf("list %s: %d %#v", product, w.Code, page)
		}
		for _, id := range []string{request, other} {
			r := httptest.NewRequest(http.MethodGet, "/", nil)
			r.SetPathValue("request", id)
			w = httptest.NewRecorder()
			server.objectOperation(w, r, session)
			want := http.StatusNotFound
			if id == request {
				want = http.StatusOK
			}
			if w.Code != want {
				t.Fatalf("query %s: %d want %d", product, w.Code, want)
			}
		}
	}
	for _, product := range []string{"", "other"} {
		w := httptest.NewRecorder()
		server.list(w, httptest.NewRequest(http.MethodGet, "/", nil), Session{Account: p04Owner, Product: product, Scopes: []string{"files.read"}})
		if w.Code != http.StatusForbidden {
			t.Fatalf("list invalid product %q: %d", product, w.Code)
		}
	}
	s.mu.Lock()
	s.objectWriteErr = errors.New("PUBLIC uncertain commit")
	s.mu.Unlock()
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.SetPathValue("request", "PUBLIC_CLOUD_REQUEST_00001")
	w := httptest.NewRecorder()
	server.objectOperation(w, r, Session{Account: p04Owner, Product: "cloud", Scopes: []string{"files.write"}})
	var observed ObjectOperationObservation
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &observed) != nil || observed.Outcome != "UNKNOWN" || observed.ObjectID != "" {
		t.Fatalf("original unknown: %d %#v", w.Code, observed)
	}
}
