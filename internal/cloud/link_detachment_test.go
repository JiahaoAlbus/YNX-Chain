package cloud

import (
	"errors"
	"sync"
	"testing"
	"time"
)

func TestP04LinkDetachedRevocationTime(t *testing.T) {
	for _, source := range []string{"revoke", "list"} {
		t.Run(source, func(t *testing.T) {
			s := p04Service(t)
			defer s.Close()
			obj := p04File(t, s, p04Owner)
			link, token, err := s.CreateLink(p04Owner, obj.ID, "viewer", s.cfg.Now().Add(time.Hour))
			if err != nil {
				t.Fatal(err)
			}
			revoked, err := s.RevokeLink(p04Owner, obj.ID, link.ID)
			if err != nil {
				t.Fatal(err)
			}
			original := *revoked.RevokedAt
			if source == "revoke" {
				*revoked.RevokedAt = original.Add(time.Hour)
			} else {
				links, e := s.Links(p04Owner, obj.ID)
				if e != nil {
					t.Fatal(e)
				}
				*links[0].RevokedAt = original.Add(time.Hour)
			}
			links, err := s.Links(p04Owner, obj.ID)
			if err != nil || !links[0].RevokedAt.Equal(original) {
				t.Fatal("returned link changed stored revocation", links, err)
			}
			if _, err = s.ResolveLink(token); !errors.Is(err, ErrDenied) {
				t.Fatal("revoked link became usable", err)
			}
		})
	}
}

func TestP04LinkDetachedConcurrentAndCold(t *testing.T) {
	s := p04Service(t)
	obj := p04File(t, s, p04Owner)
	link, token, err := s.CreateLink(p04Owner, obj.ID, "viewer", s.cfg.Now().Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	revoked, err := s.RevokeLink(p04Owner, obj.ID, link.ID)
	if err != nil {
		t.Fatal(err)
	}
	original := *revoked.RevokedAt
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		for i := 0; i < 1000; i++ {
			*revoked.RevokedAt = original.Add(time.Duration(i) * time.Second)
		}
	}()
	go func() {
		defer wg.Done()
		for i := 0; i < 1000; i++ {
			list, e := s.Links(p04Owner, obj.ID)
			if e != nil || !list[0].RevokedAt.Equal(original) {
				t.Error("link history changed", e)
				return
			}
		}
	}()
	wg.Wait()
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
	links, err := reopened.Links(p04Owner, obj.ID)
	if err != nil || !links[0].RevokedAt.Equal(original) {
		t.Fatal("cold revocation changed", err)
	}
	if _, err = reopened.ResolveLink(token); !errors.Is(err, ErrDenied) {
		t.Fatal("cold revoked link usable", err)
	}
}
