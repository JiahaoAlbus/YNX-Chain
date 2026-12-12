package cloud

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestP04MultipartPublicViewHidesProviderRefs(t *testing.T) {
	cfg := p04PrivateHostConfig(t)
	cfg.Cloud.WalletVerifier = acceptWallet{}
	h, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		if h != nil {
			p04ClosePrivateHost(t, h)
		}
	}()
	s, _ := h.Service()
	server, _ := h.Server()
	body := []byte("PUBLIC multipart view")
	token, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "PUBLIC_MPO_VIEW", []string{"files.write"}))
	if err != nil {
		t.Fatal(err)
	}
	u, err := s.InitiateMultipart(owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC.bin"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal(err)
	}
	call := func(method, path string, data []byte) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, bytes.NewReader(data))
		r.Header.Set("Authorization", "Bearer "+token)
		r.Header.Set("X-Content-SHA256", hashBytes(body))
		w := httptest.NewRecorder()
		server.Handler().ServeHTTP(w, r)
		return w
	}
	w := call(http.MethodPut, "/api/v1/multipart/"+u.ID+"/parts/1", body)
	var p map[string]json.RawMessage
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &p) != nil {
		t.Fatal("part HTTP failed", w.Code)
	}
	if _, ok := p["ref"]; ok {
		t.Fatal("part HTTP exposed provider reference")
	}
	var number, size int
	var hash string
	_ = json.Unmarshal(p["number"], &number)
	_ = json.Unmarshal(p["size"], &size)
	_ = json.Unmarshal(p["hash"], &hash)
	if number != 1 || size != len(body) || hash != hashBytes(body) {
		t.Fatal("part response lost public selection")
	}
	stored, err := s.GetMultipart(owner, u.ID)
	if err != nil || stored.Parts[1].Ref == "" {
		t.Fatal("original provider ref not retained internally", err)
	}
	w = call(http.MethodGet, "/api/v1/multipart/"+u.ID, nil)
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), stored.Parts[1].Ref) {
		t.Fatal("upload HTTP exposed provider reference", w.Code)
	}
	var view struct {
		ID    string                                `json:"id"`
		Parts map[string]map[string]json.RawMessage `json:"parts"`
	}
	if json.Unmarshal(w.Body.Bytes(), &view) != nil || view.ID != u.ID || len(view.Parts) != 1 {
		t.Fatal("upload response lost normal fields")
	}
	if _, ok := view.Parts["1"]["ref"]; ok {
		t.Fatal("upload part exposed provider reference")
	}
	w = call(http.MethodPost, "/api/v1/multipart/"+u.ID+"/complete", []byte(`{"parts":[1]}`))
	if w.Code != http.StatusCreated {
		t.Fatal("normal completion failed", w.Code, w.Body.String())
	}
	var object Object
	if json.Unmarshal(w.Body.Bytes(), &object) != nil || object.ID == "" {
		t.Fatal("completed object missing")
	}
	p04ClosePrivateHost(t, h)
	h = nil
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ = h.Service()
	_, cold, err := s.Content(owner, object.ID, 0)
	if err != nil || !bytes.Equal(cold, body) {
		t.Fatal("cold completed content differs", err)
	}
}
