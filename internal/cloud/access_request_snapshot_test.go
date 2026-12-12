package cloud

import (
	"bufio"
	"bytes"
	"context"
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

func TestP04AccessApprovalKillKeepsOriginalUnknown(t *testing.T) {
	if os.Getenv("P04_ACCESS_APPROVAL_CHILD") == "1" {
		dir := os.Getenv("P04_ACCESS_APPROVAL_DIR")
		s, err := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
		if err != nil {
			os.Exit(21)
		}
		obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
		if err != nil {
			os.Exit(22)
		}
		request, err := s.RequestAccess(viewer, obj.ID, "viewer", "PUBLIC")
		if err != nil {
			os.Exit(23)
		}
		s.cfg.stateDirectorySync = func(string) error {
			fmt.Println("PUBLIC_APPROVAL_RENAMED " + obj.ID + " " + request.ID)
			_, _ = io.Copy(io.Discard, os.Stdin)
			return errors.New("PUBLIC interrupted")
		}
		_, _ = s.DecideAccess(owner, "cloud", request.ID, "approved")
		os.Exit(24)
	}
	dir := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(exe, "-test.run=^TestP04AccessApprovalKillKeepsOriginalUnknown$")
	cmd.Env = []string{"P04_ACCESS_APPROVAL_CHILD=1", "P04_ACCESS_APPROVAL_DIR=" + dir}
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
	if err != nil || len(fields) != 3 || fields[0] != "PUBLIC_APPROVAL_RENAMED" {
		t.Fatal("original approval window not reached", err)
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
	if _, err = s.Get(viewer, fields[1]); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("cold candidate authorized recipient", err)
	}
	if _, err = s.AccessRequests(owner, fields[1]); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("cold candidate decision became definite", err)
	}
	if _, err = s.DecideAccess(owner, "cloud", fields[2], "approved"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("cold original was replayed", err)
	}
	observation, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || observation.Action != "access.approved" || observation.Outcome != "COMMITTED" {
		t.Fatal("original did not reconcile", observation, err)
	}
	if _, err = s.Get(viewer, fields[1]); err != nil {
		t.Fatal("confirmed inherited grant unavailable", err)
	}
	if len(s.state.Grants) != 1 {
		t.Fatal("unexpected grant count", len(s.state.Grants))
	}
}

func TestP04AccessRequestWithoutShareProofDenied(t *testing.T) {
	cfg := p04PrivateHostConfig(t)
	cfg.Cloud.WalletVerifier = acceptWallet{}
	h, err := OpenOriginalPrivateHost(context.Background(), cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer p04ClosePrivateHost(t, h)
	s, _ := h.Service()
	server, _ := h.Server()
	obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	env := testWalletEnvelope(t, s, "cloud", "PUBLIC_ACCESS_UNSHARED", []string{"files.read"})
	env.WalletApproval.Account = viewer
	challenge, err := s.CreateWalletChallenge(env.AuthorizationRequest, env.WalletApproval)
	if err != nil {
		t.Fatal(err)
	}
	env.GatewayCompletion.Challenge = challenge
	token, _, err := s.CreateSession(context.Background(), env)
	if err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest(http.MethodPost, "/api/v1/objects/"+obj.ID+"/access-requests", strings.NewReader(`{"role":"viewer","message":"PUBLIC"}`))
	r.Header.Set("Authorization", "Bearer "+token)
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	server.Handler().ServeHTTP(w, r)
	if w.Code != http.StatusForbidden || len(s.state.AccessRequests) != 0 {
		t.Fatal("request without share proof was admitted", w.Code)
	}
}

func TestP04AccessRequestDefiniteFailureRestoresOriginal(t *testing.T) {
	s := p04Service(t)
	dir := filepath.Dir(s.cfg.StatePath)
	defer func() {
		_ = os.Chmod(dir, 0700)
		if s != nil {
			_ = s.Close()
		}
	}()
	obj := p04File(t, s, owner)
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
	_, err = s.RequestAccess(viewer, obj.ID, "viewer", "PUBLIC original request")
	if err == nil || errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, os.ErrPermission) {
		t.Fatal("expected definite request failure", err)
	}
	if err = os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	after, err := snapshotObjectState(s.state)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("failed request changed original memory", err)
	}
	requests, err := s.AccessRequests(owner, obj.ID)
	if err != nil || len(requests) != 0 {
		t.Fatal("failed request remained visible", requests, err)
	}
	persisted, err := os.ReadFile(s.cfg.StatePath)
	if err != nil || !bytes.Equal(disk, persisted) {
		t.Fatal("failed request changed durable original", err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	requests, err = s.AccessRequests(owner, obj.ID)
	if err != nil || len(requests) != 0 {
		t.Fatal("cold failed request remained visible", requests, err)
	}
}

func TestP04AccessDenialDefiniteFailureRestoresOriginal(t *testing.T) {
	s := p04Service(t)
	dir := filepath.Dir(s.cfg.StatePath)
	defer func() {
		_ = os.Chmod(dir, 0700)
		if s != nil {
			_ = s.Close()
		}
	}()
	obj := p04File(t, s, owner)
	request, err := s.RequestAccess(viewer, obj.ID, "viewer", "PUBLIC original request")
	if err != nil {
		t.Fatal(err)
	}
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
	_, err = s.DecideAccess(owner, "cloud", request.ID, "denied")
	if err == nil || errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, os.ErrPermission) {
		t.Fatal("expected definite denial failure", err)
	}
	if err = os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	after, err := snapshotObjectState(s.state)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("failed denial changed original memory", err)
	}
	requests, err := s.AccessRequests(owner, obj.ID)
	if err != nil || len(requests) != 1 || requests[0].Status != "pending" || requests[0].DecidedAt != nil {
		t.Fatal("failed denial changed request", requests, err)
	}
	persisted, err := os.ReadFile(s.cfg.StatePath)
	if err != nil || !bytes.Equal(disk, persisted) {
		t.Fatal("failed denial changed durable original", err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	requests, err = s.AccessRequests(owner, obj.ID)
	if err != nil || len(requests) != 1 || requests[0].ID != request.ID || requests[0].Status != "pending" {
		t.Fatal("cold original denial changed", requests, err)
	}
}

func TestP04AccessDecisionReturnedTimeCannotMutateOriginal(t *testing.T) {
	s := p04Service(t)
	defer s.Close()
	obj := p04File(t, s, owner)
	request, err := s.RequestAccess(viewer, obj.ID, "viewer", "PUBLIC original request")
	if err != nil {
		t.Fatal(err)
	}
	decision, err := s.DecideAccess(owner, "cloud", request.ID, "approved")
	if err != nil || decision.DecidedAt == nil {
		t.Fatal("approval failed", err)
	}
	original := *decision.DecidedAt
	*decision.DecidedAt = original.Add(24 * time.Hour)
	requests, err := s.AccessRequests(owner, obj.ID)
	if err != nil || len(requests) != 1 || requests[0].DecidedAt == nil || !requests[0].DecidedAt.Equal(original) {
		t.Fatal("returned decision changed original", err)
	}
	*requests[0].DecidedAt = original.Add(48 * time.Hour)
	again, err := s.AccessRequests(owner, obj.ID)
	if err != nil || len(again) != 1 || again[0].DecidedAt == nil || !again[0].DecidedAt.Equal(original) {
		t.Fatal("returned request changed original", err)
	}
}

func TestP04AccessDecisionDefiniteFailureNeverGrants(t *testing.T) {
	s := p04Service(t)
	dir := filepath.Dir(s.cfg.StatePath)
	defer func() {
		_ = os.Chmod(dir, 0700)
		if s != nil {
			_ = s.Close()
		}
	}()
	obj := p04File(t, s, owner)
	request, err := s.RequestAccess(viewer, obj.ID, "viewer", "PUBLIC original request")
	if err != nil {
		t.Fatal(err)
	}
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
	_, err = s.DecideAccess(owner, "cloud", request.ID, "approved")
	if err == nil || errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, os.ErrPermission) {
		t.Fatal("expected definite permission failure", err)
	}
	if err = os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Get(viewer, obj.ID); !errors.Is(err, ErrDenied) {
		t.Fatal("failed approval granted access", err)
	}
	after, err := snapshotObjectState(s.state)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatal("failed approval changed original memory", err)
	}
	persisted, err := os.ReadFile(s.cfg.StatePath)
	if err != nil || !bytes.Equal(disk, persisted) {
		t.Fatal("failed approval changed durable original", err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if _, err = s.Get(viewer, obj.ID); !errors.Is(err, ErrDenied) {
		t.Fatal("cold approval granted access", err)
	}
	requests, err := s.AccessRequests(owner, obj.ID)
	if err != nil || len(requests) != 1 || requests[0].ID != request.ID || requests[0].Status != "pending" {
		t.Fatal("cold original request changed", requests, err)
	}
}

func TestP04AccessApprovalUnknownDoesNotAuthorizeCold(t *testing.T) {
	s := p04Service(t)
	s.cfg.WalletVerifier = acceptWallet{}
	dir := filepath.Dir(s.cfg.StatePath)
	obj := p04File(t, s, owner)
	request, err := s.RequestAccess(viewer, obj.ID, "viewer", "PUBLIC original request")
	if err != nil {
		t.Fatal(err)
	}
	ownerToken, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "PUBLIC_ACCESS_OWNER", []string{"audit.read", "files.read", "permissions.manage"}))
	if err != nil {
		t.Fatal(err)
	}
	viewerEnv := testWalletEnvelope(t, s, "cloud", "PUBLIC_ACCESS_VIEWER", []string{"files.read"})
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
	cause := errors.New("PUBLIC access approval sync failure")
	s.cfg.stateDirectorySync = func(string) error { return cause }
	r := httptest.NewRequest(http.MethodPost, "/api/v1/access-requests/"+request.ID+"/decision", strings.NewReader(`{"decision":"approved"}`))
	r.Header.Set("Authorization", "Bearer "+ownerToken)
	r.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	NewServer(s).Handler().ServeHTTP(w, r)
	if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"outcome":"UNKNOWN"`) || !errors.Is(s.objectWriteErr, cause) {
		t.Fatal("original approval UNKNOWN lost", w.Code)
	}
	if s.objectPending == nil || s.objectPending.action != "access.approved" {
		t.Fatal("original approval journal missing")
	}
	check := func(service *Service) {
		t.Helper()
		if _, e := service.Get(viewer, obj.ID); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("uncertain approval authorized or denied reader", e)
		}
		if _, e := service.ListPage(viewer, ListOptions{Product: "cloud"}); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("uncertain approval gave definite recipient list", e)
		}
		if _, e := service.AccessRequests(owner, obj.ID); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("request decision became definite", e)
		}
		if _, e := service.Audit(owner, "cloud"); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("approval audit became definite", e)
		}
		if _, _, e := service.ExportOwnedData(context.Background(), owner, "cloud"); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("approval export became definite", e)
		}
		if _, e := service.Get(owner, obj.ID); e != nil {
			t.Fatal("confirmed owner access blocked", e)
		}
		handler := NewServer(service).Handler()
		for _, item := range []struct{ token, path string }{{viewerToken, "/api/v1/objects/" + obj.ID}, {viewerToken, "/api/v1/objects"}, {ownerToken, "/api/v1/objects/" + obj.ID + "/access-requests"}, {ownerToken, "/api/v1/audit"}, {ownerToken, "/api/v1/export"}} {
			r := httptest.NewRequest(http.MethodGet, item.path, nil)
			r.Header.Set("Authorization", "Bearer "+item.token)
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)
			if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"outcome":"UNKNOWN"`) {
				t.Fatal("HTTP approval became definite", item.path, w.Code)
			}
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
	observation, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || observation.Action != "access.approved" || observation.Outcome != "COMMITTED" {
		t.Fatal("original approval did not reconcile", observation, err)
	}
	if _, err = s.Get(viewer, obj.ID); err != nil {
		t.Fatal("confirmed original grant unavailable", err)
	}
	requests, err := s.AccessRequests(owner, obj.ID)
	if err != nil || len(requests) != 1 || requests[0].ID != request.ID || requests[0].Status != "approved" {
		t.Fatal("confirmed original decision missing", requests, err)
	}
}

func TestP04AccessRequestAndDenialUnknownColdObservation(t *testing.T) {
	for _, stage := range []string{"request", "denied"} {
		t.Run(stage, func(t *testing.T) {
			s := p04Service(t)
			s.cfg.WalletVerifier = acceptWallet{}
			dir := filepath.Dir(s.cfg.StatePath)
			obj := p04File(t, s, owner)
			var original AccessRequest
			var err error
			if stage == "denied" {
				original, err = s.RequestAccess(viewer, obj.ID, "viewer", "PUBLIC request")
				if err != nil {
					t.Fatal(err)
				}
			}
			token, _, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "PUBLIC_ACCESS_UNKNOWN_"+stage, []string{"audit.read", "files.read", "permissions.manage"}))
			if err != nil {
				t.Fatal(err)
			}
			cause := errors.New("PUBLIC access request sync failure")
			s.cfg.stateDirectorySync = func(string) error { return cause }
			if stage == "request" {
				_, err = s.RequestAccess(viewer, obj.ID, "viewer", "PUBLIC request")
			} else {
				_, err = s.DecideAccess(owner, "cloud", original.ID, "denied")
			}
			if !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, cause) {
				t.Fatal("original UNKNOWN lost cause", err)
			}
			if s.objectPending == nil || s.objectPending.action != "access."+stage {
				t.Fatal("original journal missing")
			}
			check := func(service *Service) {
				t.Helper()
				if _, e := service.AccessRequests(owner, obj.ID); !errors.Is(e, errObjectCommitUnknown) {
					t.Fatal("request list became definite", e)
				}
				if _, e := service.Audit(owner, "cloud"); !errors.Is(e, errObjectCommitUnknown) {
					t.Fatal("request audit became definite", e)
				}
				if _, _, e := service.ExportOwnedData(context.Background(), owner, "cloud"); !errors.Is(e, errObjectCommitUnknown) {
					t.Fatal("request export became definite", e)
				}
				if _, e := service.Get(viewer, obj.ID); !errors.Is(e, ErrDenied) {
					t.Fatal("request changed viewer authorization", e)
				}
				if _, e := service.Get(owner, obj.ID); e != nil {
					t.Fatal("owner access blocked", e)
				}
				handler := NewServer(service).Handler()
				for _, path := range []string{"/api/v1/objects/" + obj.ID + "/access-requests", "/api/v1/audit", "/api/v1/export"} {
					r := httptest.NewRequest(http.MethodGet, path, nil)
					r.Header.Set("Authorization", "Bearer "+token)
					w := httptest.NewRecorder()
					handler.ServeHTTP(w, r)
					if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), `"outcome":"UNKNOWN"`) {
						t.Fatal("HTTP request became definite", path, w.Code)
					}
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
			observation, err := s.ReconcileObjectCommit(context.Background())
			if err != nil || observation.Action != "access."+stage || observation.Outcome != "COMMITTED" {
				t.Fatal("original did not reconcile", observation, err)
			}
			requests, err := s.AccessRequests(owner, obj.ID)
			if err != nil || len(requests) != 1 {
				t.Fatal("confirmed request missing", requests, err)
			}
			want := "pending"
			if stage == "denied" {
				want = "denied"
				if requests[0].ID != original.ID {
					t.Fatal("original request changed")
				}
			}
			if requests[0].Status != want {
				t.Fatal("confirmed original status differs", requests[0].Status)
			}
		})
	}
}

func TestP04AccessApprovalUnknownFencesInheritedGrant(t *testing.T) {
	s := p04Service(t)
	dir := filepath.Dir(s.cfg.StatePath)
	folder, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFolder, Name: "PUBLIC folder"})
	if err != nil {
		t.Fatal(err)
	}
	child, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, ParentID: folder.ID, Name: "PUBLIC child", Content: []byte("child")})
	if err != nil {
		t.Fatal(err)
	}
	request, err := s.RequestAccess(viewer, folder.ID, "viewer", "PUBLIC request")
	if err != nil {
		t.Fatal(err)
	}
	cause := errors.New("PUBLIC inherited approval sync failure")
	s.cfg.stateDirectorySync = func(string) error { return cause }
	if _, err = s.DecideAccess(owner, "cloud", request.ID, "approved"); !errors.Is(err, errObjectCommitUnknown) || !errors.Is(err, cause) {
		t.Fatal("original approval UNKNOWN lost cause", err)
	}
	check := func(service *Service) {
		t.Helper()
		if _, e := service.Get(viewer, child.ID); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("uncertain inherited grant authorized or denied", e)
		}
		if _, e := service.Get(owner, child.ID); e != nil {
			t.Fatal("confirmed owner child blocked", e)
		}
		if _, e := service.AccessRequests(owner, folder.ID); !errors.Is(e, errObjectCommitUnknown) {
			t.Fatal("original request became definite", e)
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
	obs, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || obs.Action != "access.approved" || obs.Outcome != "COMMITTED" {
		t.Fatal("original inherited approval did not reconcile", obs, err)
	}
	if _, err = s.Get(viewer, child.ID); err != nil {
		t.Fatal("confirmed inherited grant unavailable", err)
	}
	if len(s.state.Grants) != 1 {
		t.Fatal("approval created unexpected grants", len(s.state.Grants))
	}
}
