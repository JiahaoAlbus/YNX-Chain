package cloud

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestP04PendingACLDoesNotAuthorizeRecipientReads(t *testing.T) {
	s := p04Service(t)
	defer s.Close()
	obj := p04File(t, s, p04Owner)
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC ACL post-rename sync failure") }
	if _, err := s.Grant(p04Owner, obj.ID, p04Other, "viewer", nil); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("missing UNKNOWN", err)
	}
	if _, err := s.Get(p04Other, obj.ID); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("uncertain grant authorized or denied a definite recipient read", err)
	}
	if _, err := s.ListPage(p04Other, ListOptions{Product: "cloud"}); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("list claimed definite access", err)
	}
	if _, err := s.Audit(p04Other, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("audit claimed definite access", err)
	}
	if _, err := s.Get(p04Owner, obj.ID); err != nil {
		t.Fatal("owner read blocked", err)
	}
}

func TestP04PendingACLActualHTTPDoesNotExposeSharedFile(t *testing.T) {
	cfg := p04PrivateHostConfig(t)
	cfg.Cloud.WalletVerifier = acceptWallet{}
	h, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer p04ClosePrivateHost(t, h)
	s, _ := h.Service()
	server, _ := h.Server()
	obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC pending", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	foreign, err := s.Create(context.Background(), owner, CreateObjectRequest{Product: "docs", Kind: KindDoc, Name: "PUBLIC docs", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	session := func(account, nonce string) string {
		e := testWalletEnvelope(t, s, "cloud", nonce, []string{"files.read"})
		if account != owner {
			e.WalletApproval.Account = account
			c, err := s.CreateWalletChallenge(e.AuthorizationRequest, e.WalletApproval)
			if err != nil {
				t.Fatal(err)
			}
			e.GatewayCompletion.Challenge = c
		}
		token, _, err := s.CreateSession(context.Background(), e)
		if err != nil {
			t.Fatal(err)
		}
		return token
	}
	ownerToken := session(owner, "PUBLIC_ACL_PENDING_OWNER")
	viewerToken := session(viewer, "PUBLIC_ACL_PENDING_VIEWER")
	request := func(path, token string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, path, nil)
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		server.Handler().ServeHTTP(w, r)
		return w
	}
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC ACL pending sync") }
	if _, err = s.Grant(owner, obj.ID, viewer, "viewer", nil); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal(err)
	}
	for _, path := range []string{"/api/v1/objects/" + obj.ID, "/api/v1/objects/" + obj.ID + "/content", "/api/v1/objects"} {
		w := request(path, viewerToken)
		if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"outcome":"UNKNOWN"`) {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body.String())
		}
	}
	if w := request("/api/v1/objects/"+obj.ID, ownerToken); w.Code != http.StatusOK {
		t.Fatal("owner blocked", w.Code, w.Body.String())
	}
	if w := request("/api/v1/objects/"+foreign.ID, viewerToken); w.Code != http.StatusForbidden {
		t.Fatal("cross-product object admitted or disclosed pending state", w.Code, w.Body.String())
	}
	s.cfg.stateDirectorySync = nil
	if _, err = s.ReconcileObjectCommit(context.Background()); err != nil {
		t.Fatal(err)
	}
	if w := request("/api/v1/objects/"+obj.ID+"/content", viewerToken); w.Code != http.StatusOK || w.Body.String() != "PUBLIC" {
		t.Fatal("confirmed share unavailable", w.Code, w.Body.String())
	}
}

func TestP04PendingACLRevokeAndDenyAreNotDefinite(t *testing.T) {
	for _, action := range []string{"revoke", "deny"} {
		t.Run(action, func(t *testing.T) {
			s := p04Service(t)
			defer s.Close()
			obj := p04File(t, s, p04Owner)
			grant, err := s.Grant(p04Owner, obj.ID, p04Other, "viewer", nil)
			if err != nil {
				t.Fatal(err)
			}
			s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC ACL sync") }
			if action == "revoke" {
				_, err = s.RevokeGrant(p04Owner, obj.ID, grant.ID)
			} else {
				_, err = s.SetShareAccessOnce(context.Background(), p04Owner, obj.ID, p04Other, false, 1, "PUBLIC_acl_pending_deny_001")
			}
			if !errors.Is(err, errObjectCommitUnknown) {
				t.Fatal(err)
			}
			if _, err = s.Get(p04Other, obj.ID); !errors.Is(err, errObjectCommitUnknown) {
				t.Fatal("uncertain revoke was definite", err)
			}
			s.cfg.stateDirectorySync = nil
			if _, err = s.ReconcileObjectCommit(context.Background()); err != nil {
				t.Fatal(err)
			}
			if _, err = s.Get(p04Other, obj.ID); !errors.Is(err, ErrDenied) {
				t.Fatal("confirmed revoke not enforced", err)
			}
		})
	}
}

func TestP04PendingACLUnrelatedMutationKeepsConfirmedShare(t *testing.T) {
	s := p04Service(t)
	defer s.Close()
	obj := p04File(t, s, p04Owner)
	if _, err := s.Grant(p04Owner, obj.ID, p04Other, "viewer", nil); err != nil {
		t.Fatal(err)
	}
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC unrelated star sync") }
	if _, err := s.SetStar(p04Owner, obj.ID, true); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal(err)
	}
	s.mu.Lock()
	role := s.role(p04Other, s.state.Objects[obj.ID])
	s.mu.Unlock()
	if role != "viewer" {
		t.Fatal("confirmed share changed during unrelated mutation", role)
	}
	if _, err := s.Get(p04Other, obj.ID); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("unconfirmed star metadata became definite", err)
	}
	s.cfg.stateDirectorySync = syncObjectDirectory
	observed, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || observed.Action != "object.star" || observed.Outcome != "COMMITTED" {
		t.Fatal("original star did not reconcile", observed, err)
	}
	if _, err = s.Get(p04Other, obj.ID); err != nil {
		t.Fatal("confirmed share unavailable after reconciliation", err)
	}
}

func TestP04PendingACLInheritedReadsColdAndReconcile(t *testing.T) {
	cfg := p04PrivateHostConfig(t)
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
	parent, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFolder, Name: "PUBLIC parent"})
	if err != nil {
		t.Fatal(err)
	}
	child, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, ParentID: parent.ID, Name: "PUBLIC child", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	unrelated := p04File(t, s, p04Other)
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC ACL directory sync") }
	if _, err = s.Grant(p04Owner, parent.ID, p04Other, "viewer", nil); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal(err)
	}
	check := func() {
		if _, err := s.Get(p04Other, child.ID); !errors.Is(err, errObjectCommitUnknown) {
			t.Fatal("inherited child not fenced", err)
		}
		if _, _, err := s.Content(p04Other, child.ID, 0); !errors.Is(err, errObjectCommitUnknown) {
			t.Fatal("inherited content not fenced", err)
		}
		if _, err := s.Get(p04Other, unrelated.ID); err != nil {
			t.Fatal("unrelated owned file blocked", err)
		}
		if _, err := s.List(p04Other, ListOptions{Product: "cloud"}); !errors.Is(err, errObjectCommitUnknown) {
			t.Fatal("list claimed completeness", err)
		}
	}
	check()
	p04ClosePrivateHost(t, h)
	h = nil
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ = h.Service()
	check()
	if _, err = s.ReconcileObjectCommit(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, _, err = s.Content(p04Other, child.ID, 0); err != nil {
		t.Fatal("confirmed inherited access unavailable", err)
	}
}
