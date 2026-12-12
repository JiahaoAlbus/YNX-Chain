package cloud

import (
	"context"
	"errors"
	"path/filepath"
	"sync"
	"testing"
)

func TestP04OriginalGrantRevokeSnapshotColdAndConcurrent(t *testing.T) {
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
	a, err := s.Grant(owner, obj.ID, viewer, "viewer", nil)
	if err != nil {
		t.Fatal(err)
	}
	b, err := s.Grant(owner, obj.ID, viewer, "viewer", nil)
	if err != nil {
		t.Fatal(err)
	}
	in := grantRevokeInput{ObjectID: obj.ID, GrantID: a.ID}
	id := "PUBLIC_GRANT_REVOKE_ORIGINAL_01"
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err = s.enterOriginalGrantRevoke(cancelled, owner, "cloud", id, in, nil); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if _, err = s.enterOriginalGrantRevoke(context.Background(), viewer, "cloud", "PUBLIC_GRANT_REVOKE_DENIED_01", in, nil); err == nil {
		t.Fatal("viewer revoked grant")
	}
	var wg sync.WaitGroup
	results := make(chan grantRevokeObservation, 8)
	failures := make(chan error, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			v, e := s.enterOriginalGrantRevoke(context.Background(), owner, "cloud", id, in, nil)
			if e != nil {
				failures <- e
			} else {
				results <- v
			}
		}()
	}
	wg.Wait()
	close(results)
	close(failures)
	for e := range failures {
		t.Fatal(e)
	}
	var first grantRevokeObservation
	count := 0
	for v := range results {
		if count == 0 {
			first = v
		}
		count++
		if v != first || v.Outcome != "COMMITTED" {
			t.Fatal(v)
		}
	}
	if count != 8 || s.state.Grants[a.ID].RevokedAt == nil || s.state.Grants[b.ID].RevokedAt != nil {
		t.Fatal("wrong grants revoked")
	}
	if _, err = s.Get(viewer, obj.ID); err != nil {
		t.Fatal("remaining grant lost", err)
	}
	if _, err = s.enterOriginalGrantRevoke(context.Background(), owner, "cloud", id, grantRevokeInput{ObjectID: obj.ID, GrantID: b.ID}, nil); !errors.Is(err, errObjectOperationConflict) {
		t.Fatal(err)
	}
	if _, err = s.GetObjectOperation(owner, "cloud", id); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	cold, err := s.originalGrantRevoke(owner, "cloud", id, nil)
	if err != nil || cold != first {
		t.Fatal(cold, err)
	}
	if _, err = s.enterOriginalGrantRevoke(context.Background(), owner, "cloud", "PUBLIC_GRANT_REVOKE_SECOND_01", grantRevokeInput{ObjectID: obj.ID, GrantID: b.ID}, nil); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Get(viewer, obj.ID); err == nil {
		t.Fatal("access survived both revocations")
	}
	if cold, err = s.originalGrantRevoke(owner, "cloud", id, nil); err != nil || cold != first {
		t.Fatal(cold, err)
	}
}

func TestP04OriginalGrantRevokeUncertainCommit(t *testing.T) {
	s := testService(t, nil)
	defer s.Close()
	obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	g, err := s.Grant(owner, obj.ID, viewer, "viewer", nil)
	if err != nil {
		t.Fatal(err)
	}
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC directory sync uncertain") }
	id := "PUBLIC_GRANT_REVOKE_UNKNOWN_01"
	if _, err = s.enterOriginalGrantRevoke(context.Background(), owner, "cloud", id, grantRevokeInput{ObjectID: obj.ID, GrantID: g.ID}, nil); err == nil {
		t.Fatal("uncertain write accepted")
	}
	v, err := s.originalGrantRevoke(owner, "cloud", id, nil)
	if err != nil || v.Outcome != "UNKNOWN" {
		t.Fatal(v, err)
	}
	if _, err = s.Get(viewer, obj.ID); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatal("uncertain ACL visible", err)
	}
}

func TestP04OriginalGrantRevokeRetiredSession(t *testing.T) {
	s := testService(t, nil)
	defer s.Close()
	obj, err := s.Create(context.Background(), owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	g, err := s.Grant(owner, obj.ID, viewer, "viewer", nil)
	if err != nil {
		t.Fatal(err)
	}
	token, session, err := s.CreateSession(context.Background(), testWalletEnvelope(t, s, "cloud", "PUBLIC_REVOKE_SESSION_01", []string{"files.read", "permissions.manage"}))
	if err != nil {
		t.Fatal(err)
	}
	session.Scopes = append([]string(nil), session.Scopes...)
	if err = s.RevokeSession(token); err != nil {
		t.Fatal(err)
	}
	_, err = s.enterOriginalGrantRevoke(context.Background(), owner, "cloud", "PUBLIC_GRANT_REVOKE_SESSION_01", grantRevokeInput{ObjectID: obj.ID, GrantID: g.ID}, &session)
	if !errors.Is(err, ErrDenied) || s.state.Grants[g.ID].RevokedAt != nil {
		t.Fatal("retired session entered", err)
	}
}
