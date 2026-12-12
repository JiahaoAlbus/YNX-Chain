package cloud

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestP04VersionPublicViewHidesProviderRefs(t *testing.T) {
	for _, product := range []string{"cloud", "docs"} {
		t.Run(product, func(t *testing.T) {
			cfg := p04PrivateHostConfig(t)
			cfg.Cloud.WalletVerifier = acceptWallet{}
			h, err := OpenOriginalPrivateHost(context.Background(), cfg)
			if err != nil {
				t.Fatal(err)
			}
			defer p04ClosePrivateHost(t, h)
			s, _ := h.Service()
			server, _ := h.Server()
			kind := KindFile
			scopes := []string{"files.read", "files.write"}
			if product == "docs" {
				kind = KindDoc
				scopes = []string{"documents.read", "documents.write"}
			}
			token, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, product, "PUBLIC_VERSION_VIEW_"+product, scopes))
			if err != nil {
				t.Fatal(err)
			}
			obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Product: product, Kind: kind, Name: "PUBLIC.txt", Content: []byte("one")})
			if err != nil {
				t.Fatal(err)
			}
			if product == "docs" {
				obj, err = s.SaveDocument(context.Background(), owner, obj.ID, SaveDocumentRequest{BaseVersion: obj.Version, Content: []byte("two")})
			} else {
				obj, err = s.PutObjectVersion(context.Background(), owner, obj.ID, obj.Revision, strings.NewReader("two"), nil)
			}
			if err != nil {
				t.Fatal(err)
			}
			ref := s.state.Versions[obj.ID][0].BlobPath
			if ref == "" {
				t.Fatal("original reference missing")
			}
			call := func(method, path string) *httptest.ResponseRecorder {
				r := httptest.NewRequest(method, path, nil)
				r.Header.Set("Authorization", "Bearer "+token)
				w := httptest.NewRecorder()
				server.Handler().ServeHTTP(w, r)
				return w
			}
			w := call(http.MethodGet, "/api/v1/objects/"+obj.ID+"/versions")
			if w.Code != http.StatusOK || strings.Contains(w.Body.String(), ref) {
				t.Fatal("versions exposed provider reference", w.Code)
			}
			var views []map[string]json.RawMessage
			if json.Unmarshal(w.Body.Bytes(), &views) != nil || len(views) != 2 {
				t.Fatal("version fields lost", w.Code)
			}
			for _, v := range views {
				if _, ok := v["blobPath"]; ok {
					t.Fatal("version exposed provider reference")
				}
				if len(v["number"]) == 0 || len(v["hash"]) == 0 || len(v["binding"]) == 0 {
					t.Fatal("version binding lost")
				}
			}
			w = call(http.MethodPost, "/api/v1/objects/"+obj.ID+"/versions/1/restore")
			if w.Code != http.StatusOK {
				t.Fatal("restore failed", w.Code, w.Body.String())
			}
			_, content, err := s.Content(owner, obj.ID, 0)
			if err != nil || string(content) != "one" {
				t.Fatal("restored content differs", err)
			}
		})
	}
}
