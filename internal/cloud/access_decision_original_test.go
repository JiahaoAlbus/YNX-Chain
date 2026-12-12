package cloud

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func TestP04OriginalAccessDecisionSnapshotAndCold(t *testing.T) {
	dir := t.TempDir()
	cfg := Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")}
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	request, err := s.RequestAccess(viewer, obj.ID, "viewer", "PUBLIC")
	if err != nil {
		t.Fatal(err)
	}
	in := accessDecisionInput{ObjectID: obj.ID, AccessRequestID: request.ID, Decision: "approved"}
	id := "PUBLIC_DECISION_ORIGINAL_0001"
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err = s.enterOriginalAccessDecision(cancelled, owner, "cloud", id, in); !errors.Is(err, context.Canceled) {
		t.Fatal("cancelled decision entered", err)
	}
	if len(s.state.Grants) != 0 || s.state.AccessRequests[request.ID].Status != "pending" {
		t.Fatal("cancelled decision changed state")
	}
	result, err := s.enterOriginalAccessDecision(context.Background(), owner, "cloud", id, in)
	if err != nil || result.Outcome != "COMMITTED" || result.GrantID == "" {
		t.Fatal(result, err)
	}
	again, err := s.enterOriginalAccessDecision(context.Background(), owner, "cloud", id, in)
	if err != nil || again != result {
		t.Fatal("original changed", again, err)
	}
	bad := in
	bad.Decision = "denied"
	if _, err = s.enterOriginalAccessDecision(context.Background(), owner, "cloud", id, bad); !errors.Is(err, errObjectOperationConflict) {
		t.Fatal("different decision accepted", err)
	}
	if _, err = s.enterOriginalAccessDecision(context.Background(), viewer, "cloud", "PUBLIC_OTHER_DECISION_0001", in); err == nil {
		t.Fatal("non-manager decided")
	}
	if _, err = s.GetObjectOperation(owner, "cloud", id); !errors.Is(err, ErrNotFound) {
		t.Fatal("decision misclassified as object create", err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	cold, err := s.originalAccessDecision(owner, "cloud", id)
	if err != nil || cold != result {
		t.Fatal("cold original", cold, err)
	}
	if _, err = s.RevokeGrant(owner, obj.ID, result.GrantID); err != nil {
		t.Fatal(err)
	}
	after, err := s.originalAccessDecision(owner, "cloud", id)
	if err != nil || after != result {
		t.Fatal("original lost after revoke", after, err)
	}
	if _, err = s.Get(viewer, obj.ID); err == nil {
		t.Fatal("revoked grant remained active")
	}
}

func TestP04OriginalAccessDecisionConcurrentOneGrant(t *testing.T) {
	s := testService(t, nil)
	defer s.Close()
	obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	req, err := s.RequestAccess(viewer, obj.ID, "viewer", "PUBLIC")
	if err != nil {
		t.Fatal(err)
	}
	in := accessDecisionInput{ObjectID: obj.ID, AccessRequestID: req.ID, Decision: "approved"}
	var wg sync.WaitGroup
	results := make(chan accessDecisionObservation, 8)
	failures := make(chan error, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			v, e := s.enterOriginalAccessDecision(context.Background(), owner, "cloud", "PUBLIC_CONCURRENT_DECISION_01", in)
			if e != nil {
				failures <- e
				return
			}
			results <- v
		}()
	}
	wg.Wait()
	close(results)
	close(failures)
	for e := range failures {
		t.Fatal(e)
	}
	grant := ""
	count := 0
	for v := range results {
		count++
		if grant == "" {
			grant = v.GrantID
		}
		if v.Outcome != "COMMITTED" || v.GrantID != grant {
			t.Fatal("different original", v)
		}
	}
	if count != 8 || grant == "" || len(s.state.Grants) != 1 {
		t.Fatal("decision replayed", count, len(s.state.Grants))
	}
}

func TestP04OriginalAccessDecisionDeniedDoesNotGrant(t *testing.T) {
	s := testService(t, nil)
	defer s.Close()
	obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	req, err := s.RequestAccess(viewer, obj.ID, "viewer", "PUBLIC")
	if err != nil {
		t.Fatal(err)
	}
	in := accessDecisionInput{ObjectID: obj.ID, AccessRequestID: req.ID, Decision: "denied"}
	got, err := s.enterOriginalAccessDecision(context.Background(), owner, "cloud", "PUBLIC_DECISION_DENIED_0001", in)
	if err != nil || got.Outcome != "COMMITTED" || got.Decision != "denied" || got.GrantID != "" || len(s.state.Grants) != 0 {
		t.Fatal("denial created a grant", got, err)
	}
	if _, err = s.Get(viewer, obj.ID); err == nil {
		t.Fatal("denial granted access")
	}
}

func TestP04OriginalAccessDecisionRejectsRetiredSession(t *testing.T) {
	s := testService(t, nil)
	defer s.Close()
	obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	req, err := s.RequestAccess(viewer, obj.ID, "viewer", "PUBLIC")
	if err != nil {
		t.Fatal(err)
	}
	mint := func(nonce string) (string, Session) {
		t.Helper()
		token, session, e := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", nonce, []string{"files.read", "permissions.manage"}))
		if e != nil {
			t.Fatal(e)
		}
		return token, session
	}
	token, selected := mint("PUBLIC_DECISION_SESSION_01")
	selected.Scopes = append([]string(nil), selected.Scopes...)
	if err = s.RevokeSession(token); err != nil {
		t.Fatal(err)
	}
	in := accessDecisionInput{ObjectID: obj.ID, AccessRequestID: req.ID, Decision: "approved"}
	if _, err = s.enterOriginalAccessDecisionForSession(context.Background(), owner, "cloud", "PUBLIC_DECISION_SESSION_001", in, &selected); !errors.Is(err, ErrDenied) {
		t.Fatal("retired session entered decision", err)
	}
	if s.state.AccessRequests[req.ID].Status != "pending" || len(s.state.Grants) != 0 {
		t.Fatal("retired session changed original")
	}
	token, selected = mint("PUBLIC_DECISION_SESSION_02")
	selected.Scopes = append([]string(nil), selected.Scopes...)
	if _, err = s.enterOriginalAccessDecisionForSession(context.Background(), owner, "cloud", "PUBLIC_DECISION_SESSION_001", in, &selected); err != nil {
		t.Fatal(err)
	}
	if err = s.RevokeSession(token); err != nil {
		t.Fatal(err)
	}
	if _, err = s.originalAccessDecisionForSession(owner, "cloud", "PUBLIC_DECISION_SESSION_001", &selected); !errors.Is(err, ErrDenied) {
		t.Fatal("retired session read decision", err)
	}
}

func TestP04OriginalAccessDecisionKilledColdUnknown(t *testing.T) {
	if os.Getenv("P04_DECISION_CHILD") == "1" {
		dir := os.Getenv("P04_DECISION_DIR")
		s, e := New(Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")})
		if e != nil {
			os.Exit(21)
		}
		obj, e := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
		if e != nil {
			os.Exit(22)
		}
		req, e := s.RequestAccess(viewer, obj.ID, "viewer", "PUBLIC")
		if e != nil {
			os.Exit(23)
		}
		s.cfg.stateDirectorySync = func(string) error {
			fmt.Println("PUBLIC_DECISION_RENAMED", obj.ID)
			_, _ = io.Copy(io.Discard, os.Stdin)
			return errors.New("PUBLIC interrupted")
		}
		_, _ = s.enterOriginalAccessDecision(context.Background(), owner, "cloud", "PUBLIC_DECISION_KILLED_0001", accessDecisionInput{ObjectID: obj.ID, AccessRequestID: req.ID, Decision: "approved"})
		os.Exit(24)
	}
	dir := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(exe, "-test.run=^TestP04OriginalAccessDecisionKilledColdUnknown$")
	cmd.Env = []string{"P04_DECISION_CHILD=1", "P04_DECISION_DIR=" + dir}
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
	if err != nil || len(fields) != 2 || fields[0] != "PUBLIC_DECISION_RENAMED" {
		t.Fatal("commit window not reached", err)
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
	obs, err := s.originalAccessDecision(owner, "cloud", "PUBLIC_DECISION_KILLED_0001")
	if err != nil || obs.Outcome != "UNKNOWN" {
		t.Fatal("cold uncertainty lost", obs, err)
	}
	if _, err = s.Get(viewer, fields[1]); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("uncertain grant used", err)
	}
	journal, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || journal.Action != "access.approved" || journal.Outcome != "COMMITTED" {
		t.Fatal("original reconciliation", journal, err)
	}
	obs, err = s.originalAccessDecision(owner, "cloud", "PUBLIC_DECISION_KILLED_0001")
	if err != nil || obs.Outcome != "COMMITTED" || obs.GrantID == "" || len(s.state.Grants) != 1 {
		t.Fatal("original not recovered", obs, err)
	}
}

func TestP04OriginalAccessDecisionUnknownDoesNotClaimCommit(t *testing.T) {
	dir := t.TempDir()
	cfg := Config{StatePath: filepath.Join(dir, "state.json"), ObjectDir: filepath.Join(dir, "objects")}
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	request, err := s.RequestAccess(viewer, obj.ID, "viewer", "PUBLIC")
	if err != nil {
		t.Fatal(err)
	}
	in := accessDecisionInput{ObjectID: obj.ID, AccessRequestID: request.ID, Decision: "approved"}
	id := "PUBLIC_DECISION_UNKNOWN_0001"
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC post-rename uncertainty") }
	if _, err = s.enterOriginalAccessDecision(context.Background(), owner, "cloud", id, in); err == nil {
		t.Fatal("uncertain commit reported success")
	}
	obs, err := s.originalAccessDecision(owner, "cloud", id)
	if err != nil || obs.Outcome != "UNKNOWN" {
		t.Fatal("uncertain decision exposed", obs, err)
	}
	if _, err = s.enterOriginalAccessDecision(context.Background(), owner, "cloud", id, in); err == nil {
		t.Fatal("uncertain decision re-entered")
	}
}
