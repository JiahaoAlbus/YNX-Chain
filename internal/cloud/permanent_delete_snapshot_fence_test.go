package cloud

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestP04PermanentDeleteUnknownColdVisibility(t *testing.T) {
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
	version := s.state.Versions[obj.ID][0]
	calls := 0
	s.cfg.ObjectStore = p04EraseCountStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}, deletes: &calls}
	envelope := testWalletEnvelope(t, s, "cloud", "PUBLIC_DELETE_FENCE", []string{"files.read"})
	envelope.WalletApproval.Account = p04Owner
	challenge, e := s.CreateWalletChallenge(envelope.AuthorizationRequest, envelope.WalletApproval)
	if e != nil {
		t.Fatal(e)
	}
	envelope.GatewayCompletion.Challenge = challenge
	token, _, e := s.CreateSession(context.Background(), envelope)
	if e != nil {
		t.Fatal(e)
	}
	if _, err = s.SetTrash(p04Owner, obj.ID, true); err != nil {
		t.Fatal(err)
	}
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC permanent delete sync failure") }
	if err = s.DeleteObject(p04Owner, obj.ID); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("original delete not UNKNOWN", err)
	}
	verify := func(stage string) {
		t.Helper()
		if _, e := s.Get(p04Owner, obj.ID); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal(stage, "object definite", e)
		}
		if _, e := s.Versions(p04Owner, obj.ID); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal(stage, "versions definite", e)
		}
		if _, e := s.List(p04Owner, ListOptions{Product: "cloud", View: "trash"}); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal(stage, "trash definite", e)
		}
		if _, e := s.ListPage(p04Owner, ListOptions{Product: "cloud", View: "trash", Limit: 20, Snapshot: "begin"}); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal(stage, "trash page definite", e)
		}
		if _, e := s.Audit(p04Owner, "cloud"); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal(stage, "audit definite", e)
		}
		if _, e := s.BlobDeletions(p04Owner, "cloud"); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal(stage, "deletion records definite", e)
		}
		if _, _, e := s.ExportOwnedData(context.Background(), p04Owner, "cloud"); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal(stage, "export definite", e)
		}
		if _, e := s.List(p04Other, ListOptions{Product: "cloud"}); e != nil {
			t.Fatal(stage, "unrelated active list blocked", e)
		}
	}
	verify("hot")
	if calls != 0 {
		t.Fatal("provider entered before original confirmed", calls)
	}
	handler, _ := h.Handler()
	server := httptest.NewServer(handler)
	for _, path := range []string{"/api/v1/objects/" + obj.ID, "/api/v1/objects?view=trash"} {
		request, e := http.NewRequest(http.MethodGet, server.URL+path, nil)
		if e != nil {
			t.Fatal(e)
		}
		request.Header.Set("Authorization", "Bearer "+token)
		response, e := server.Client().Do(request)
		if e != nil {
			t.Fatal(e)
		}
		_ = response.Body.Close()
		if response.StatusCode != http.StatusServiceUnavailable {
			t.Fatal("unknown HTTP status", response.StatusCode)
		}
	}
	server.Close()
	p04ClosePrivateHost(t, h)
	h = nil
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ = h.Service()
	verify("cold")
	result, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || result.Action != "object.delete" || result.Outcome != "COMMITTED" {
		t.Fatal("original reconcile", result, err)
	}
	if _, err = s.Get(p04Owner, obj.ID); !errors.Is(err, ErrNotFound) {
		t.Fatal("confirmed deletion unavailable", err)
	}
	if calls != 0 {
		t.Fatal("reconcile entered provider", calls)
	}
	if _, err = s.cfg.ObjectStore.Get(context.Background(), version.BlobPath, version.Hash); err != nil {
		t.Fatal("original bytes were removed without provider step", err)
	}
}

func TestP04PermanentDeleteDefiniteFailureAndNormalSuccess(t *testing.T) {
	s := p04Service(t)
	defer s.Close()
	obj := p04File(t, s, p04Owner)
	if _, err := s.SetTrash(p04Owner, obj.ID, true); err != nil {
		t.Fatal(err)
	}
	calls := 0
	s.cfg.ObjectStore = p04EraseCountStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}, deletes: &calls}
	before, err := os.ReadFile(s.cfg.StatePath)
	if err != nil {
		t.Fatal(err)
	}
	audit := len(s.state.Audit)
	dir := filepath.Dir(s.cfg.StatePath)
	if err = os.Chmod(dir, 0500); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(dir, 0700)
	if err = s.DeleteObject(p04Owner, obj.ID); err == nil || errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("expected definite failure", err)
	}
	if calls != 0 || len(s.state.Audit) != audit {
		t.Fatal("failed delete entered provider or retained audit", calls)
	}
	if got, e := s.Get(p04Owner, obj.ID); e != nil || got.ID != obj.ID || got.TrashedAt == nil {
		t.Fatal("failed delete removed original", e)
	}
	after, err := os.ReadFile(s.cfg.StatePath)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("failed delete changed snapshot", err)
	}
	if err = os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if err = s.DeleteObject(p04Owner, obj.ID); err != nil || calls != 1 {
		t.Fatal("normal delete", err, calls)
	}
	if _, err = s.Get(p04Owner, obj.ID); !errors.Is(err, ErrNotFound) {
		t.Fatal("normal delete not applied", err)
	}
}

func TestP04PermanentDeleteColdRetainsOriginalCleanup(t *testing.T) {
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
	v := s.state.Versions[obj.ID][0]
	envelope := testWalletEnvelope(t, s, "cloud", "PUBLIC_DELETE_CLEANUP_HTTP", []string{"files.write"})
	envelope.WalletApproval.Account = p04Owner
	challenge, e := s.CreateWalletChallenge(envelope.AuthorizationRequest, envelope.WalletApproval)
	if e != nil {
		t.Fatal(e)
	}
	envelope.GatewayCompletion.Challenge = challenge
	token, _, e := s.CreateSession(context.Background(), envelope)
	if e != nil {
		t.Fatal(e)
	}
	if _, err = s.SetTrash(p04Owner, obj.ID, true); err != nil {
		t.Fatal(err)
	}
	calls := 0
	s.cfg.ObjectStore = p04EraseCountStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}, deletes: &calls}
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC delete publication unknown") }
	if err = s.DeleteObject(p04Owner, obj.ID); !errors.Is(err, errObjectCommitUnknown) || calls != 0 {
		t.Fatal("original delete", err, calls)
	}
	p04ClosePrivateHost(t, h)
	h = nil
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ = h.Service()
	if _, err = s.BlobDeletions(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("cold original should be unknown", err)
	}
	result, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || result.Action != "object.delete" || result.Outcome != "COMMITTED" {
		t.Fatal("original reconcile", result, err)
	}
	records, err := s.BlobDeletions(p04Owner, "cloud")
	if err != nil || len(records) != 1 || records[0].Status != "pending" || records[0].Hash != v.Hash || records[0].OriginalObjectID != obj.ID || records[0].Ref != "" {
		t.Fatal("original cleanup lost", records, err)
	}
	if calls != 0 {
		t.Fatal("provider entered during reconcile", calls)
	}
	s.cfg.ObjectStore = p04EraseCountStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}, deletes: &calls}
	handler, _ := h.Handler()
	done := make(chan struct{}, 2)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { handler.ServeHTTP(w, r); done <- struct{}{} }))
	defer server.Close()
	call := func(method, path string) (*http.Response, []byte) {
		t.Helper()
		r, e := http.NewRequest(method, server.URL+path, nil)
		if e != nil {
			t.Fatal(e)
		}
		r.Header.Set("Authorization", "Bearer "+token)
		response, e := server.Client().Do(r)
		if e != nil {
			t.Fatal(e)
		}
		b, e := io.ReadAll(response.Body)
		_ = response.Body.Close()
		if e != nil {
			t.Fatal(e)
		}
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			t.Fatal("handler did not finish")
		}
		return response, b
	}
	listed, body := call(http.MethodGet, "/api/v1/deletions")
	var actual []BlobDeletion
	if listed.StatusCode != 200 || json.Unmarshal(body, &actual) != nil || len(actual) != 1 || actual[0].ID != records[0].ID || actual[0].OriginalObjectID != obj.ID || actual[0].Ref != "" {
		t.Fatal("HTTP original selection", listed.StatusCode)
	}
	response, body := call(http.MethodPost, "/api/v1/deletions/"+records[0].ID+"/retry")
	var deletion BlobDeletion
	if response.StatusCode != 200 || json.Unmarshal(body, &deletion) != nil || deletion.ID != records[0].ID || deletion.Status != "completed" || calls != 1 {
		t.Fatal("HTTP original cleanup", response.StatusCode, calls)
	}
}

func TestP04PermanentDeleteSharedColdPreservesContent(t *testing.T) {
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
	body := []byte("PUBLIC shared original")
	first, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "first", Content: body})
	if err != nil {
		t.Fatal(err)
	}
	second, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "second", Content: body})
	if err != nil {
		t.Fatal(err)
	}
	if s.state.Versions[first.ID][0].BlobPath != s.state.Versions[second.ID][0].BlobPath {
		t.Fatal("fixture did not share original reference")
	}
	if _, err = s.SetTrash(p04Owner, first.ID, true); err != nil {
		t.Fatal(err)
	}
	calls := 0
	s.cfg.ObjectStore = p04EraseCountStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}, deletes: &calls}
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC shared delete sync failure") }
	if err = s.DeleteObject(p04Owner, first.ID); !errors.Is(err, errObjectCommitUnknown) || calls != 0 {
		t.Fatal("original", err, calls)
	}
	p04ClosePrivateHost(t, h)
	h = nil
	h, err = OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	s, _ = h.Service()
	result, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || result.Outcome != "COMMITTED" || result.Action != "object.delete" {
		t.Fatal(result, err)
	}
	records, err := s.BlobDeletions(p04Owner, "cloud")
	if err != nil || len(records) != 0 {
		t.Fatal("shared reference scheduled", records, err)
	}
	_, got, err := s.Content(p04Owner, second.ID, 0)
	if err != nil || !bytes.Equal(got, body) || calls != 0 {
		t.Fatal("shared original lost", err, calls)
	}
}
func TestP04PermanentDeleteRollbackRejectsOriginalBinding(t *testing.T) {
	state := newState()
	state.BlobDeletions["PUBLIC"] = BlobDeletion{ID: "PUBLIC", Owner: p04Owner, Product: "cloud", Hash: "PUBLIC_HASH", Ref: "PUBLIC_REF", Status: "pending", OriginalObjectID: "PUBLIC_OBJECT"}
	if _, err := marshalLegacyState(1, state); err == nil || !strings.Contains(err.Error(), "original deletion object binding") {
		t.Fatal("legacy rollback lost original identity", err)
	}
	state.BlobDeletions["PUBLIC"] = BlobDeletion{ID: "PUBLIC", Owner: p04Owner, Product: "cloud", Hash: "PUBLIC_HASH", Ref: "PUBLIC_REF", Status: "pending"}
	if _, err := marshalLegacyState(1, state); err != nil {
		t.Fatal("prior pending record compatibility changed", err)
	}
}

func TestP04PermanentDeleteUnknownProviderBlocksSameContent(t *testing.T) {
	s := p04Service(t)
	obj := p04File(t, s, p04Owner)
	_, body, err := s.Content(p04Owner, obj.ID, 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.SetTrash(p04Owner, obj.ID, true); err != nil {
		t.Fatal(err)
	}
	calls := 0
	s.cfg.ObjectStore = p04UnknownObjectDelete{ObjectStore: s.cfg.ObjectStore, calls: &calls}
	if err = s.DeleteObject(p04Owner, obj.ID); err == nil || calls != 1 {
		t.Fatal("expected unknown provider", err, calls)
	}
	if _, err = s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "same", Content: body}); !errors.Is(err, ErrInvalid) {
		t.Fatal("same content admitted before original provider outcome", err)
	}
	independent, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "other", Content: []byte("PUBLIC independent content")})
	if err != nil {
		t.Fatal("unrelated content blocked", err)
	}
	if _, err = s.PutObjectVersion(context.Background(), p04Owner, independent.ID, 1, bytes.NewReader(body), nil); !errors.Is(err, ErrInvalid) {
		t.Fatal("same content version admitted", err)
	}
	u, err := s.InitiateMultipart(p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC multipart"}, int64(len(body)), hashBytes(body))
	if err != nil {
		t.Fatal("multipart preparation", err)
	}
	if _, err = s.PutMultipartPart(context.Background(), p04Owner, u.ID, 1, body, hashBytes(body)); !errors.Is(err, ErrInvalid) {
		t.Fatal("same content part admitted", err)
	}
	cfg := s.cfg
	cfg.ObjectStore = nil
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if _, err = s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "same-cold", Content: body}); !errors.Is(err, ErrInvalid) {
		t.Fatal("cold same content admitted", err)
	}
	if calls != 1 {
		t.Fatal("provider was retried", calls)
	}
}

func TestP04PermanentDeleteKillRetainsCleanup(t *testing.T) {
	if os.Getenv("P04_DELETE_PREPARE_CHILD") == "1" {
		dir := os.Getenv("P04_DELETE_PREPARE_DIR")
		s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
		if err != nil {
			os.Exit(21)
		}
		obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
		if err != nil {
			os.Exit(22)
		}
		if _, err = s.SetTrash(p04Owner, obj.ID, true); err != nil {
			os.Exit(23)
		}
		s.cfg.stateDirectorySync = func(string) error {
			fmt.Println("PUBLIC_DELETE_RENAMED " + obj.ID)
			_, _ = io.Copy(io.Discard, os.Stdin)
			return errors.New("PUBLIC interrupted")
		}
		_ = s.DeleteObject(p04Owner, obj.ID)
		os.Exit(24)
	}
	dir := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestP04PermanentDeleteKillRetainsCleanup$")
	cmd.Env = []string{"P04_DELETE_PREPARE_CHILD=1", "P04_DELETE_PREPARE_DIR=" + dir}
	in, err := cmd.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = in.Close()
		if cmd.ProcessState == nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	})
	line, err := bufio.NewReader(out).ReadString('\n')
	fields := strings.Fields(line)
	if err != nil || len(fields) != 2 || fields[0] != "PUBLIC_DELETE_RENAMED" {
		t.Fatal("rename boundary not reached", err)
	}
	if err = cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = cmd.Wait()
	s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if _, err = s.BlobDeletions(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("killed original became definite", err)
	}
	result, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || result.Action != "object.delete" || result.Outcome != "COMMITTED" {
		t.Fatal("original reconcile", result, err)
	}
	records, err := s.BlobDeletions(p04Owner, "cloud")
	if err != nil || len(records) != 1 || records[0].OriginalObjectID != fields[1] || records[0].Status != "pending" {
		t.Fatal("killed original cleanup missing", records, err)
	}
}
