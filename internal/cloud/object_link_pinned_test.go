package cloud

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestP04OriginalLinkPinnedVersionColdExpiryAndRevocation(t *testing.T) {
	s := p04Service(t)
	now := time.Now().UTC().Truncate(time.Millisecond)
	s.cfg.Now = func() time.Time { return now }
	object := p04File(t, s, p04Owner)
	ctx := context.Background()

	create := func(request, token string, expiry time.Time) ShareLink {
		t.Helper()
		link, err := s.CreateLinkOnce(ctx, p04Owner, object.ID, request, hashBytes([]byte(token)), "viewer", expiry, 1)
		if err != nil {
			t.Fatal(err)
		}
		return link
	}
	live := "PUBLIC_ORIGINAL_LINK_LIVE"
	revoked := "PUBLIC_ORIGINAL_LINK_REVOKED"
	expired := "PUBLIC_ORIGINAL_LINK_EXPIRED"
	create("PUBLIC_original_link_live", live, now.Add(2*time.Hour))
	revokedLink := create("PUBLIC_original_link_revoked", revoked, now.Add(2*time.Hour))
	create("PUBLIC_original_link_expired", expired, now.Add(time.Hour))
	_, legacy, err := s.CreateLink(p04Owner, object.ID, "viewer", now.Add(2*time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.PutObjectVersion(ctx, p04Owner, object.ID, 1, strings.NewReader("V2"), nil); err != nil {
		t.Fatal(err)
	}
	if _, err = s.RevokeLink(p04Owner, object.ID, revokedLink.ID); err != nil {
		t.Fatal(err)
	}

	// A cold reopen keeps the original version, each revocation and each expiry.
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = New(s.cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	now = now.Add(time.Hour)
	metadata, err := s.ResolveLink(live)
	if err != nil || metadata.Version != 1 {
		t.Fatalf("original metadata = %+v, %v", metadata, err)
	}
	version, body, err := s.ResolveLinkContent(live)
	if err != nil || version.Version != 1 || string(body) != "V1" {
		t.Fatalf("original content = v%d %q, %v", version.Version, body, err)
	}
	for _, token := range []string{revoked, expired} {
		if _, body, err := s.ResolveLinkContent(token); !errors.Is(err, ErrDenied) || len(body) != 0 {
			t.Fatalf("retired original link returned %q, %v", body, err)
		}
	}
	version, body, err = s.ResolveLinkContent(legacy)
	if err != nil || version.Version != 2 || string(body) != "V2" {
		t.Fatalf("legacy content = v%d %q, %v", version.Version, body, err)
	}

	// A caller-controlled version query cannot widen the original capability.
	h := NewServerWithLimits(s, ServerLimits{MaxConcurrent: 16, RequestsPerMinute: 1000}).Handler()
	r := httptest.NewRequest(http.MethodGet, "/api/v1/shares/"+live+"/content?version=2", nil)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != http.StatusOK || w.Header().Get("X-Object-Version") != "1" || w.Body.String() != "V1" {
		t.Fatalf("original link query widened version: HTTP %d, %q", w.Code, w.Body.String())
	}

	// An inconsistent retained original is denied instead of serving another version.
	for key, operation := range s.state.ObjectOperations {
		if operation.Selection != nil && operation.Selection.TokenSHA256 == hashBytes([]byte(live)) {
			operation.Version = 2
			s.state.ObjectOperations[key] = operation
		}
	}
	if _, body, err := s.ResolveLinkContent(live); !errors.Is(err, ErrDenied) || len(body) != 0 {
		t.Fatalf("changed original binding returned %q, %v", body, err)
	}
}
