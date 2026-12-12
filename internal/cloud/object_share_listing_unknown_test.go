package cloud

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestP04OriginalShareListingsRetainUnknownAcrossColdRestart(t *testing.T) {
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
	obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC ACL", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	token, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "PUBLIC_ACL_LISTING_UNKNOWN", []string{"permissions.manage"}))
	if err != nil {
		t.Fatal(err)
	}
	readOnly, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "PUBLIC_ACL_LISTING_READ_ONLY", []string{"files.read"}))
	if err != nil {
		t.Fatal(err)
	}
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC private sync failure") }
	_, err = s.SetShareAccessOnce(context.Background(), owner, obj.ID, viewer, true, 1, "PUBLIC_acl_listing_unknown")
	if !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("original commit: %v", err)
	}
	check := func() {
		t.Helper()
		if _, err := s.Grants(owner, obj.ID); !errors.Is(err, errObjectCommitUnknown) {
			t.Fatalf("grants claimed definite: %v", err)
		}
		if _, err := s.Links(owner, obj.ID); !errors.Is(err, errObjectCommitUnknown) {
			t.Fatalf("links claimed definite: %v", err)
		}
		server, e := h.Server()
		if e != nil {
			t.Fatal(e)
		}
		for _, suffix := range []string{"grants", "links"} {
			r := httptest.NewRequest(http.MethodGet, "/api/v1/objects/"+obj.ID+"/"+suffix, nil)
			r.Header.Set("Authorization", "Bearer "+token)
			w := httptest.NewRecorder()
			server.Handler().ServeHTTP(w, r)
			if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"outcome":"UNKNOWN"`) || strings.Contains(w.Body.String(), "PUBLIC private") {
				t.Fatalf("%s listing certainty: %d %s", suffix, w.Code, w.Body.String())
			}
			r = httptest.NewRequest(http.MethodGet, "/api/v1/objects/"+obj.ID+"/"+suffix, nil)
			r.Header.Set("Authorization", "Bearer "+readOnly)
			w = httptest.NewRecorder()
			server.Handler().ServeHTTP(w, r)
			if w.Code != http.StatusForbidden {
				t.Fatalf("%s scope widened: %d", suffix, w.Code)
			}
		}
	}
	check()
	p04ClosePrivateHost(t, h)
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ = h.Service()
	check()
	observation, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || observation.Action != "permission.set" || observation.Outcome != "COMMITTED" {
		t.Fatalf("same original: %#v %v", observation, err)
	}
	if grants, err := s.Grants(owner, obj.ID); err != nil || len(grants) != 1 {
		t.Fatalf("committed original missing: %d %v", len(grants), err)
	}
	if links, err := s.Links(owner, obj.ID); err != nil || len(links) != 0 {
		t.Fatalf("normal links unavailable: %d %v", len(links), err)
	}
}

func TestP04OriginalShareListingDoesNotInventDeniedDuringUnknown(t *testing.T) {
	s := testService(t, nil)
	defer s.Close()
	ctx := context.Background()
	parent, err := s.Create(ctx, owner, CreateObjectRequest{Kind: KindFolder, Name: "PUBLIC parent"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Grant(owner, parent.ID, viewer, "editor", nil); err != nil {
		t.Fatal(err)
	}
	child, err := s.Create(ctx, viewer, CreateObjectRequest{Kind: KindFile, ParentID: parent.ID, Name: "PUBLIC child", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	token, _, err := s.CreateSession(ctx, testWalletEnvelope(t, s, "cloud", "PUBLIC_INHERITED_SHARE_UNKNOWN", []string{"permissions.manage"}))
	if err != nil {
		t.Fatal(err)
	}
	server := NewServer(s)
	request := func() *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, "/api/v1/objects/"+child.ID+"/grants", nil)
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		server.Handler().ServeHTTP(w, r)
		return w
	}
	if w := request(); w.Code != http.StatusOK {
		t.Fatalf("original inherited manager: %d", w.Code)
	}
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC uncertain deny sync") }
	if _, err = s.SetShareAccessOnce(ctx, viewer, child.ID, owner, false, 1, "PUBLIC_uncertain_inherited_deny"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal(err)
	}
	if w := request(); w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"outcome":"UNKNOWN"`) {
		t.Fatalf("uncertain deny claimed final: %d %s", w.Code, w.Body.String())
	}
	s.cfg.stateDirectorySync = nil
	if observed, err := s.ReconcileObjectCommit(ctx); err != nil || observed.Outcome != "COMMITTED" {
		t.Fatalf("original reconcile: %#v %v", observed, err)
	}
	if w := request(); w.Code != http.StatusForbidden {
		t.Fatalf("committed denial not enforced: %d", w.Code)
	}
}
