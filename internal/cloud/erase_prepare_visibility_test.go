package cloud

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestP04ErasePrepareUnknownFileVisibility(t *testing.T) {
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
	obj := p04File(t, s, p04Owner)
	doc, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Product: "docs", Kind: KindDoc, Name: "PUBLIC_DOC", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Grant(p04Owner, obj.ID, p04Other, "viewer", nil); err != nil {
		t.Fatal(err)
	}
	session := func(account, nonce string) string {
		t.Helper()
		e := testWalletEnvelope(t, s, "cloud", nonce, []string{"files.read"})
		e.WalletApproval.Account = account
		c, e2 := s.CreateWalletChallenge(e.AuthorizationRequest, e.WalletApproval)
		if e2 != nil {
			t.Fatal(e2)
		}
		e.GatewayCompletion.Challenge = c
		token, _, e2 := s.CreateSession(context.Background(), e)
		if e2 != nil {
			t.Fatal(e2)
		}
		return token
	}
	upload, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC_UPLOAD"}, 6, hashBytes([]byte("PUBLIC")))
	if err != nil {
		t.Fatal(err)
	}
	ownerToken := session(p04Owner, "PUBLIC_ERASE_OWNER")
	viewerToken := session(p04Other, "PUBLIC_ERASE_VIEWER")
	docsEnvelope := testWalletEnvelope(t, s, "docs", "PUBLIC_ERASE_DOCS", []string{"documents.read"})
	docsEnvelope.WalletApproval.Account = p04Owner
	docsChallenge, e := s.CreateWalletChallenge(docsEnvelope.AuthorizationRequest, docsEnvelope.WalletApproval)
	if e != nil {
		t.Fatal(e)
	}
	docsEnvelope.GatewayCompletion.Challenge = docsChallenge
	docsToken, _, e := s.CreateSession(context.Background(), docsEnvelope)
	if e != nil {
		t.Fatal(e)
	}
	calls := 0
	s.cfg.ObjectStore = p04EraseCountStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}, deletes: &calls}
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC erasure prepare sync failure") }
	if _, err = s.EraseProductData(context.Background(), p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("prepare not unknown", err)
	}
	if calls != 0 {
		t.Fatal("provider entered during unresolved prepare", calls)
	}
	if _, err = s.GetMultipart(p04Owner, upload.ID); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("upload became definite", err)
	}
	if _, err = s.Authenticate(ownerToken); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("erased session became definite", err)
	}
	if _, err = s.Get(p04Owner, obj.ID); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("owner file definite", err)
	}
	if _, err = s.Get(p04Other, obj.ID); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("viewer file definite", err)
	}
	if _, err = s.ListPage(p04Other, ListOptions{Product: "cloud", Limit: 20, Snapshot: "begin"}); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("viewer list definite", err)
	}
	if _, err = s.Audit(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("affected audit definite", err)
	}
	if _, _, err = s.ExportOwnedData(context.Background(), p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("affected export definite", err)
	}
	if got, err := s.Get(p04Owner, doc.ID); err != nil || got.ID != doc.ID {
		t.Fatal("unaffected product object blocked", err)
	}
	if _, err = s.ListPage(p04Owner, ListOptions{Product: "docs", Limit: 20, Snapshot: "begin"}); err != nil {
		t.Fatal("unaffected product list blocked", err)
	}
	handler, _ := h.Handler()
	server := httptest.NewServer(handler)
	defer func() { server.Close() }()
	request := func(token, path string) int {
		r, err := http.NewRequest(http.MethodGet, server.URL+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		r.Header.Set("Authorization", "Bearer "+token)
		response, err := server.Client().Do(r)
		if err != nil {
			t.Fatal(err)
		}
		_ = response.Body.Close()
		return response.StatusCode
	}
	if got := request(ownerToken, "/api/v1/objects/"+obj.ID); got != 503 {
		t.Fatal("owner HTTP falsely denied", got)
	}
	if got := request(viewerToken, "/api/v1/objects/"+obj.ID); got != 503 {
		t.Fatal("viewer HTTP falsely denied", got)
	}
	if got := request(docsToken, "/api/v1/objects/"+doc.ID); got != 200 {
		t.Fatal("unaffected product HTTP blocked", got)
	}
	server.Close()
	p04ClosePrivateHost(t, h)
	h = nil
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ = h.Service()
	handler, _ = h.Handler()
	server = httptest.NewServer(handler)
	if got := request(ownerToken, "/api/v1/objects/"+obj.ID); got != 503 {
		t.Fatal("cold owner HTTP falsely denied", got)
	}
	if got := request(viewerToken, "/api/v1/objects/"+obj.ID); got != 503 {
		t.Fatal("cold viewer HTTP falsely denied", got)
	}
	if got := request(docsToken, "/api/v1/objects/"+doc.ID); got != 200 {
		t.Fatal("cold unrelated product blocked", got)
	}
	if _, err = s.GetMultipart(p04Owner, upload.ID); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("cold upload became definite", err)
	}
	if _, err = s.Get(p04Other, obj.ID); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("cold viewer definite", err)
	}
	result, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || result.Action != "data.erase.prepare" || result.Outcome != "COMMITTED" {
		t.Fatal("original reconcile", result, err)
	}
	if _, err = s.Get(p04Other, obj.ID); !errors.Is(err, ErrNotFound) {
		t.Fatal("confirmed erasure", err)
	}
	if got := request(ownerToken, "/api/v1/objects/"+obj.ID); got != 401 {
		t.Fatal("confirmed owner session not revoked", got)
	}
	if _, err = s.GetMultipart(p04Owner, upload.ID); !errors.Is(err, ErrNotFound) {
		t.Fatal("confirmed upload remains", err)
	}
	if calls != 0 {
		t.Fatal("reconciliation entered provider", calls)
	}
}
