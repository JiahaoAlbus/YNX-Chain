package cloud

import (
	"context"
	"testing"
	"time"
)

// PUBLIC fixture: the original grant and the original access operation have
// different effects; treating the latter as the former changes permissions.
func TestP04OriginalAccessLegacyGrantNotEquivalent(t *testing.T) {
	s := p04Service(t)
	obj := p04File(t, s, p04Owner)
	expires := s.cfg.Now().Add(time.Hour)
	first, err := s.Grant(p04Owner, obj.ID, p04Other, "editor", &expires)
	if err != nil {
		t.Fatal(err)
	}
	second, err := s.Grant(p04Owner, obj.ID, p04Other, "viewer", nil)
	if err != nil {
		t.Fatal(err)
	}
	if first.ID == second.ID || first.Role != "editor" || first.ExpiresAt == nil || !first.ExpiresAt.Equal(expires) || s.state.Grants[first.ID].RevokedAt != nil {
		t.Fatal("legacy grants did not retain separate role and expiry")
	}
	_, err = s.SetShareAccessOnce(context.Background(), p04Owner, obj.ID, p04Other, true, 1, "PUBLIC_compat_access_001")
	if err != nil {
		t.Fatal(err)
	}
	if s.state.Grants[first.ID].RevokedAt == nil || s.state.Grants[second.ID].RevokedAt == nil {
		t.Fatal("access allow did not replace prior grants")
	}
	active := 0
	for _, grant := range s.state.Grants {
		if grant.ObjectID == obj.ID && grant.Principal == p04Other && grant.RevokedAt == nil {
			active++
			if grant.Role != "viewer" || grant.ExpiresAt != nil {
				t.Fatal("access allow changed semantics", grant)
			}
		}
	}
	if active != 1 {
		t.Fatalf("active grants = %d", active)
	}
}
