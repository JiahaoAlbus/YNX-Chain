package cloud

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// The directory is isolated and temporarily read-only, forcing the owned
// snapshot's temporary-file creation to fail before the state-file rename.
func TestP04LegacyGrantDefinitePersistenceFailureRestoresACL(t *testing.T) {
	for _, action := range []string{"grant", "revoke"} {
		t.Run(action, func(t *testing.T) {
			s := p04Service(t)
			defer s.Close()
			obj := p04File(t, s, p04Owner)
			var grant Grant
			var err error
			if action == "revoke" {
				grant, err = s.Grant(p04Owner, obj.ID, p04Other, "viewer", nil)
				if err != nil {
					t.Fatal(err)
				}
			}
			before, err := os.ReadFile(s.cfg.StatePath)
			if err != nil {
				t.Fatal(err)
			}
			dir := filepath.Dir(s.cfg.StatePath)
			if err = os.Chmod(dir, 0500); err != nil {
				t.Fatal(err)
			}
			defer os.Chmod(dir, 0700)
			if action == "grant" {
				_, err = s.Grant(p04Owner, obj.ID, p04Other, "editor", nil)
			} else {
				_, err = s.RevokeGrant(p04Owner, obj.ID, grant.ID)
			}
			if err == nil || errors.Is(err, errObjectCommitUnknown) {
				t.Fatal("expected definite pre-rename failure", err)
			}
			after, err := os.ReadFile(s.cfg.StatePath)
			if err != nil || string(before) != string(after) {
				t.Fatal("durable snapshot changed", err)
			}
			_, err = s.Get(p04Other, obj.ID)
			if action == "grant" && !errors.Is(err, ErrDenied) {
				t.Fatal("failed grant became effective", err)
			}
			if action == "revoke" && err != nil {
				t.Fatal("failed revoke changed current ACL", err)
			}
		})
	}
}

func TestP04LegacyGrantUnknownColdReconcilesOriginalACL(t *testing.T) {
	for _, action := range []string{"grant", "revoke"} {
		t.Run(action, func(t *testing.T) {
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
			obj := p04File(t, s, p04Owner)
			var grant Grant
			if action == "revoke" {
				grant, err = s.Grant(p04Owner, obj.ID, p04Other, "viewer", nil)
				if err != nil {
					t.Fatal(err)
				}
			}
			s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC grant directory sync failure") }
			if action == "grant" {
				_, err = s.Grant(p04Owner, obj.ID, p04Other, "viewer", nil)
			} else {
				_, err = s.RevokeGrant(p04Owner, obj.ID, grant.ID)
			}
			if !errors.Is(err, errObjectCommitUnknown) {
				t.Fatal("uncertainty lost", err)
			}
			if _, err = s.Grants(p04Owner, obj.ID); !errors.Is(err, errObjectCommitUnknown) {
				t.Fatal("hot ACL listing definite", err)
			}
			p04ClosePrivateHost(t, h)
			h = nil
			h, err = OpenOriginalPrivateHost(context.Background(), cfg)
			if err != nil {
				t.Fatal(err)
			}
			s, _ = h.Service()
			if _, err = s.Grants(p04Owner, obj.ID); !errors.Is(err, errObjectCommitUnknown) {
				t.Fatal("cold ACL listing definite", err)
			}
			observation, err := s.ReconcileObjectCommit(context.Background())
			if err != nil || observation.Outcome != "COMMITTED" || observation.ObjectID != obj.ID || observation.Action != "permission."+action {
				t.Fatal(observation, err)
			}
			_, err = s.Get(p04Other, obj.ID)
			if action == "grant" && err != nil {
				t.Fatal("committed grant unavailable", err)
			}
			if action == "revoke" && !errors.Is(err, ErrDenied) {
				t.Fatal("committed revoke ineffective", err)
			}
		})
	}
}
