package cloud

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestP04OriginalLinkResolutionRetainsUnknownAcrossColdRestart(t *testing.T) {
	cfg := p04PrivateHostConfig(t)
	h, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { p04ClosePrivateHost(t, h) }()
	s, _ := h.Service()
	obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC share", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	token, request := "PUBLIC_LINK_UNKNOWN_RESOLUTION", "PUBLIC_unknown_link_resolution"
	expires := s.cfg.Now().Add(time.Hour).Truncate(time.Millisecond)
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC injected directory sync failure") }
	_, err = s.CreateLinkOnce(context.Background(), owner, obj.ID, request, hashBytes([]byte(token)), "viewer", expires, 1)
	if !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("original commit: %v", err)
	}
	checkUnknown := func() {
		t.Helper()
		if _, err := s.ResolveLink(token); !errors.Is(err, errObjectCommitUnknown) {
			t.Fatalf("metadata certainty: %v", err)
		}
		if _, body, err := s.ResolveLinkContent(token); !errors.Is(err, errObjectCommitUnknown) || len(body) != 0 {
			t.Fatalf("content certainty: %q %v", body, err)
		}
		server, e := h.Server()
		if e != nil {
			t.Fatal(e)
		}
		for _, path := range []string{"/api/v1/shares/" + token, "/api/v1/shares/" + token + "/content"} {
			w := httptest.NewRecorder()
			server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
			if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"outcome":"UNKNOWN"`) || strings.Contains(w.Body.String(), "PUBLIC injected") {
				t.Fatalf("share HTTP certainty: %d %s", w.Code, w.Body.String())
			}
		}
	}
	checkUnknown()
	p04ClosePrivateHost(t, h)
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ = h.Service()
	checkUnknown()
	observed, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || observed.Action != "link.create" || observed.Outcome != "COMMITTED" {
		t.Fatalf("original reconciliation: %#v %v", observed, err)
	}
	if _, body, err := s.ResolveLinkContent(token); err != nil || string(body) != "PUBLIC" {
		t.Fatalf("committed original unavailable: %q %v", body, err)
	}
}
