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

func TestP04LifecyclePublicViewHidesProviderRefs(t *testing.T) {
	s := testService(t, func(cfg *Config) {
		cfg.ObjectStore = &lifecycleTestStore{LocalObjectStore: LocalObjectStore{Root: cfg.ObjectDir}}
	})
	defer s.Close()
	object, err := s.Create(context.Background(), owner, CreateObjectRequest{Product: "cloud", Kind: KindFile, Name: "PUBLIC.bin", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	ref := s.state.Versions[object.ID][0].BlobPath
	if ref == "" {
		t.Fatal("original reference missing")
	}
	token, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "PUBLIC_LIFECYCLE_VIEW", []string{"files.read", "files.write"}))
	if err != nil {
		t.Fatal(err)
	}
	handler := NewServer(s).Handler()
	call := func(method, path, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, bytes.NewBufferString(body))
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	check := func(m map[string]json.RawMessage) {
		t.Helper()
		if _, ok := m["ref"]; ok {
			t.Fatal("transition exposed provider ref")
		}
		if _, ok := m["resultRef"]; ok {
			t.Fatal("transition exposed result ref")
		}
		if len(m["id"]) == 0 || len(m["status"]) == 0 || len(m["providerEvidence"]) == 0 {
			t.Fatal("public transition evidence or status lost")
		}
	}
	w := call(http.MethodPost, "/api/v1/objects/"+object.ID+"/storage-class", `{"target":"cold"}`)
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), ref) {
		t.Fatal("transition exposed provider path", w.Code)
	}
	var result map[string]json.RawMessage
	if json.Unmarshal(w.Body.Bytes(), &result) != nil {
		t.Fatal("invalid transition")
	}
	check(result)
	w = call(http.MethodGet, "/api/v1/storage-transitions?objectId="+object.ID, "")
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), ref) {
		t.Fatal("transition history exposed provider path", w.Code)
	}
	var history []map[string]json.RawMessage
	if json.Unmarshal(w.Body.Bytes(), &history) != nil || len(history) != 1 {
		t.Fatal("transition history missing")
	}
	check(history[0])
	_, content, err := s.Content(owner, object.ID, 0)
	if err != nil || string(content) != "PUBLIC" {
		t.Fatal("transition lost content", err)
	}
}
