package cloud

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestP04StarSnapshotDefiniteFailureRetainsOriginal(t *testing.T) {
	s := p04Service(t)
	dir := filepath.Dir(s.cfg.StatePath)
	defer func() { _ = os.Chmod(dir, 0700); _ = s.Close() }()
	obj := p04File(t, s, p04Owner)
	before, err := snapshotObjectState(s.state)
	if err != nil {
		t.Fatal(err)
	}
	disk, err := os.ReadFile(s.cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.Chmod(dir, 0500); err != nil {
		t.Fatal(err)
	}
	_, err = s.SetStar(p04Owner, obj.ID, true)
	if err == nil || errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, os.ErrPermission) {
		t.Fatal("expected definite failure with original cause", err)
	}
	if err = os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	after, err := snapshotObjectState(s.state)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("failed star changed in-memory original", err)
	}
	persisted, err := os.ReadFile(s.cfg.StatePath)
	if err != nil || !bytes.Equal(disk, persisted) {
		t.Fatal("failed star changed durable original", err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	cold, err := s.Get(p04Owner, obj.ID)
	if err != nil || cold.Starred {
		t.Fatal("cold original star changed", cold.Starred, err)
	}
}

func TestP04StarSnapshotUnknownActualHTTPColdReconcile(t *testing.T) {
	s := p04Service(t)
	s.cfg.WalletVerifier = acceptWallet{}
	dir := filepath.Dir(s.cfg.StatePath)
	obj := p04File(t, s, owner)
	other, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC other", Content: []byte("other")})
	if err != nil {
		t.Fatal(err)
	}
	folder, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFolder, Name: "PUBLIC independent folder"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Grant(owner, obj.ID, viewer, "viewer", nil); err != nil {
		t.Fatal(err)
	}
	token, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "PUBLIC_STAR_OWNER", []string{"audit.read", "files.read", "files.write"}))
	if err != nil {
		t.Fatal(err)
	}
	viewerEnv := testWalletEnvelope(t, s, "cloud", "PUBLIC_STAR_VIEWER", []string{"files.read"})
	viewerEnv.WalletApproval.Account = viewer
	challenge, err := s.CreateWalletChallenge(viewerEnv.AuthorizationRequest, viewerEnv.WalletApproval)
	if err != nil {
		t.Fatal(err)
	}
	viewerEnv.GatewayCompletion.Challenge = challenge
	viewerToken, _, err := s.CreateSession(context.Background(), viewerEnv)
	if err != nil {
		t.Fatal(err)
	}
	cause := errors.New("PUBLIC star directory sync failure")
	s.cfg.stateDirectorySync = func(string) error { return cause }
	r := httptest.NewRequest(http.MethodPost, "/api/v1/objects/"+obj.ID+"/star", strings.NewReader(`{"starred":true}`))
	r.Header.Set("Authorization", "Bearer "+token)
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	NewServer(s).Handler().ServeHTTP(w, r)
	if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"outcome":"UNKNOWN"`) || !errors.Is(s.objectWriteErr, cause) {
		t.Fatal("star original UNKNOWN or cause lost", w.Code)
	}
	if s.objectPending == nil || s.objectPending.action != "object.star" {
		t.Fatal("original star journal missing")
	}
	check := func(service *Service) {
		t.Helper()
		if _, e := service.Get(owner, obj.ID); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("original star became definite", e)
		}
		if _, e := service.Get(viewer, obj.ID); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("shared star became definite", e)
		}
		if e := service.CheckObjectProduct(viewer, obj.ID, "cloud"); e != nil {
			t.Fatal("confirmed share authorization blocked", e)
		}
		if versions, e := service.Versions(viewer, obj.ID); e != nil || len(versions) != 1 {
			t.Fatal("unaffected shared version list blocked", e)
		}
		if _, e := service.ListPage(owner, ListOptions{Product: "cloud", View: "starred"}); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("starred list became definite", e)
		}
		if _, e := service.Audit(owner, "cloud"); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("star audit became definite", e)
		}
		if _, _, e := service.ExportOwnedData(context.Background(), owner, "cloud"); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("star export became definite", e)
		}
		if _, e := service.Get(owner, other.ID); e != nil {
			t.Fatal("unrelated object blocked", e)
		}
		if _, e := service.ListPage(owner, ListOptions{Product: "docs"}); e != nil {
			t.Fatal("other product blocked", e)
		}
		if _, e := service.ListPage(owner, ListOptions{Product: "cloud", ParentID: folder.ID}); e != nil {
			t.Fatal("unrelated folder listing blocked", e)
		}
		if _, e := service.ListPage(owner, ListOptions{Product: "cloud", Query: "NO_MATCH_PUBLIC"}); e != nil {
			t.Fatal("unrelated search blocked", e)
		}
		if _, e := service.Get(p04Other, obj.ID); !errors.Is(e, ErrDenied) {
			t.Fatal("unrelated account outcome changed", e)
		}
		handler := NewServer(service).Handler()
		versionRequest := httptest.NewRequest(http.MethodGet, "/api/v1/objects/"+obj.ID+"/versions", nil)
		versionRequest.Header.Set("Authorization", "Bearer "+viewerToken)
		versionReply := httptest.NewRecorder()
		handler.ServeHTTP(versionReply, versionRequest)
		if versionReply.Code != http.StatusOK || strings.Contains(versionReply.Body.String(), `"starred"`) {
			t.Fatal("unaffected shared versions HTTP blocked", versionReply.Code)
		}
		independent := httptest.NewRequest(http.MethodGet, "/api/v1/objects?parentId="+folder.ID, nil)
		independent.Header.Set("Authorization", "Bearer "+token)
		independentReply := httptest.NewRecorder()
		handler.ServeHTTP(independentReply, independent)
		if independentReply.Code != http.StatusOK {
			t.Fatal("unrelated folder HTTP blocked", independentReply.Code)
		}
		for _, path := range []string{"/api/v1/objects/" + obj.ID, "/api/v1/objects?view=starred", "/api/v1/audit", "/api/v1/export"} {
			r := httptest.NewRequest(http.MethodGet, path, nil)
			r.Header.Set("Authorization", "Bearer "+token)
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"outcome":"UNKNOWN"`) {
				t.Fatal("HTTP star became definite", path, w.Code)
			}
		}
		r := httptest.NewRequest(http.MethodGet, "/api/v1/objects/"+obj.ID, nil)
		r.Header.Set("Authorization", "Bearer "+viewerToken)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != http.StatusServiceUnavailable {
			t.Fatal("shared HTTP star became definite", w.Code)
		}
	}
	check(s)
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	check(s)
	observed, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || observed.Action != "object.star" || observed.Outcome != "COMMITTED" {
		t.Fatal("original star did not reconcile", observed, err)
	}
	got, err := s.Get(owner, obj.ID)
	if err != nil || !got.Starred {
		t.Fatal("confirmed star missing", got.Starred, err)
	}
	page, err := s.ListPage(owner, ListOptions{Product: "cloud", View: "starred"})
	if err != nil || len(page.Items) != 1 || page.Items[0].ID != obj.ID {
		t.Fatal("confirmed starred list missing", err)
	}
}

func TestP04StarSnapshotEditorUnknownFencesOwnerExport(t *testing.T) {
	s := p04Service(t)
	dir := filepath.Dir(s.cfg.StatePath)
	obj := p04File(t, s, owner)
	if _, err := s.Grant(owner, obj.ID, viewer, "editor", nil); err != nil {
		t.Fatal(err)
	}
	cause := errors.New("PUBLIC editor star sync failure")
	s.cfg.stateDirectorySync = func(string) error { return cause }
	if _, err := s.setStarInProduct(viewer, "cloud", obj.ID, true); !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, cause) {
		t.Fatal("editor original UNKNOWN lost cause", err)
	}
	check := func(service *Service) {
		t.Helper()
		if _, _, e := service.ExportOwnedData(context.Background(), owner, "cloud"); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("owner export treated editor star as definite", e)
		}
		if _, e := service.Audit(viewer, "cloud"); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("editor audit treated star as definite", e)
		}
		if _, e := service.Get(owner, obj.ID); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("owner read treated editor star as definite", e)
		}
		if _, _, e := service.ExportOwnedData(context.Background(), viewer, "cloud"); e != nil {
			t.Fatal("unrelated owner export blocked", e)
		}
	}
	check(s)
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	check(s)
	observed, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || observed.Action != "object.star" || observed.Outcome != "COMMITTED" {
		t.Fatal("editor original did not reconcile", observed, err)
	}
	got, err := s.Get(owner, obj.ID)
	if err != nil || !got.Starred {
		t.Fatal("confirmed editor star missing", err)
	}
}
