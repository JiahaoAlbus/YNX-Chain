package cloud

import (
	"sync"
	"testing"
	"time"
)

func TestP04GrantDetachedTimeValues(t *testing.T) {
	for _, source := range []string{"input", "created", "listed", "revoked", "listed-revoked"} {
		t.Run(source, func(t *testing.T) {
			s := p04Service(t)
			defer s.Close()
			obj := p04File(t, s, p04Owner)
			expires := s.cfg.Now().Add(time.Hour)
			grant, err := s.Grant(p04Owner, obj.ID, p04Other, "viewer", &expires)
			if err != nil {
				t.Fatal(err)
			}
			switch source {
			case "input":
				expires = s.cfg.Now().Add(-time.Hour)
			case "created":
				*grant.ExpiresAt = s.cfg.Now().Add(-time.Hour)
			case "listed":
				list, e := s.Grants(p04Owner, obj.ID)
				if e != nil {
					t.Fatal(e)
				}
				*list[0].ExpiresAt = s.cfg.Now().Add(-time.Hour)
			case "revoked", "listed-revoked":
				revoked, e := s.RevokeGrant(p04Owner, obj.ID, grant.ID)
				if e != nil {
					t.Fatal(e)
				}
				original := *revoked.RevokedAt
				if source == "revoked" {
					*revoked.RevokedAt = original.Add(time.Hour)
				} else {
					list, e := s.Grants(p04Owner, obj.ID)
					if e != nil {
						t.Fatal(e)
					}
					*list[0].RevokedAt = original.Add(time.Hour)
				}
				list, e := s.Grants(p04Owner, obj.ID)
				if e != nil || !list[0].RevokedAt.Equal(original) {
					t.Fatal("returned revoke time mutated stored ACL", list, e)
				}
				return
			}
			if _, err = s.Get(p04Other, obj.ID); err != nil {
				t.Fatal("caller changed stored expiry", err)
			}
		})
	}
}

func TestP04GrantDetachedConcurrentReaders(t *testing.T) {
	s := p04Service(t)
	defer s.Close()
	obj := p04File(t, s, p04Owner)
	expires := s.cfg.Now().Add(time.Hour)
	if _, err := s.Grant(p04Owner, obj.ID, p04Other, "viewer", &expires); err != nil {
		t.Fatal(err)
	}
	list, err := s.Grants(p04Owner, obj.ID)
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		for i := 0; i < 1000; i++ {
			*list[0].ExpiresAt = expires.Add(time.Duration(i) * time.Second)
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; i < 1000; i++ {
			if _, err := s.Get(p04Other, obj.ID); err != nil {
				t.Error(err)
				return
			}
		}
	}()
	wg.Wait()
	current, err := s.Grants(p04Owner, obj.ID)
	if err != nil || !current[0].ExpiresAt.Equal(expires) {
		t.Fatal("external copy changed original", err)
	}
}

func TestP04GrantDetachedAfterLaterSnapshotCold(t *testing.T) {
	s := p04Service(t)
	obj := p04File(t, s, p04Owner)
	expires := s.cfg.Now().Add(time.Hour)
	original := expires
	grant, err := s.Grant(p04Owner, obj.ID, p04Other, "viewer", &expires)
	if err != nil {
		t.Fatal(err)
	}
	expires = expires.Add(-2 * time.Hour)
	*grant.ExpiresAt = expires
	if _, err = s.SetStar(p04Owner, obj.ID, true); err != nil {
		t.Fatal(err)
	}
	cfg := s.cfg
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	if _, err = reopened.Get(p04Other, obj.ID); err != nil {
		t.Fatal("later snapshot persisted changed caller input", err)
	}
	list, err := reopened.Grants(p04Owner, obj.ID)
	if err != nil || !list[0].ExpiresAt.Equal(original) {
		t.Fatal("cold expiry differs", err)
	}
}
