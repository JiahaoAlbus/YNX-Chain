package cloud

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestP04PaginationRejectsChangedSelection(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	now := time.Now().UTC().Add(-time.Hour)
	s.cfg.Now = func() time.Time { return now }
	create := func(name string) Object {
		t.Helper()
		now = now.Add(time.Second)
		obj, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: name, Content: []byte(name)})
		if err != nil {
			t.Fatal(err)
		}
		return obj
	}
	oldest := create("PUBLIC old")
	_ = create("PUBLIC middle")
	newest := create("PUBLIC new")
	first, err := s.ListPage(p04Owner, ListOptions{Product: "cloud", Limit: 1, Snapshot: "begin"})
	if err != nil || len(first.Items) != 1 || first.Items[0].ID != newest.ID || first.NextCursor != newest.ID || first.Snapshot == "" {
		t.Fatalf("first page: %+v %v", first, err)
	}
	now = now.Add(time.Second)
	if _, err = s.SetStar(p04Owner, oldest.ID, true); err != nil {
		t.Fatal(err)
	}
	second, err := s.ListPage(p04Owner, ListOptions{Product: "cloud", Limit: 2, Cursor: first.NextCursor, Snapshot: first.Snapshot})
	if err == nil || !strings.Contains(err.Error(), "listing changed") {
		t.Fatalf("changed selection reported a complete page: %+v %v", second, err)
	}
}

func TestP04PaginationSnapshotActualHTTP(t *testing.T) {
	s := testService(t, nil)
	t.Cleanup(func() { _ = s.Close() })
	ctx := context.Background()
	token, _, err := s.CreateSession(ctx, testWalletEnvelope(t, s, "cloud", "PUBLIC_LIST_SNAPSHOT", []string{"files.read", "files.write"}))
	if err != nil {
		t.Fatal(err)
	}
	old, err := s.Create(ctx, owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC old", Content: []byte("PUBLIC old")})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.Create(ctx, owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC new", Content: []byte("PUBLIC new")}); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(NewServerWithLimits(s, ServerLimits{MaxConcurrent: 8, RequestsPerMinute: 1000}).Handler())
	defer srv.Close()
	get := func(path string) (int, http.Header, []byte) {
		t.Helper()
		r, e := http.NewRequest(http.MethodGet, srv.URL+path, nil)
		if e != nil {
			t.Fatal(e)
		}
		r.Header.Set("Authorization", "Bearer "+token)
		resp, e := srv.Client().Do(r)
		if e != nil {
			t.Fatal(e)
		}
		defer resp.Body.Close()
		body, e := io.ReadAll(resp.Body)
		if e != nil {
			t.Fatal(e)
		}
		return resp.StatusCode, resp.Header, body
	}
	status, header, _ := get("/api/v1/session")
	if status != 200 || !strings.Contains(" "+header.Get("X-Cloud-Object-Protocols")+" ", " list-snapshot-v1 ") {
		t.Fatalf("discovery status=%d", status)
	}
	status, header, raw := get("/api/v1/objects?limit=1&snapshot=begin")
	var page ObjectPage
	if status != 200 || json.Unmarshal(raw, &page) != nil || len(page.Items) != 1 || page.NextCursor != page.Items[0].ID || len(page.Snapshot) != 67 || header.Get("Cache-Control") != "no-store" {
		t.Fatalf("first page status=%d", status)
	}
	if _, err = s.SetStar(owner, old.ID, true); err != nil {
		t.Fatal(err)
	}
	status, _, raw = get("/api/v1/objects?limit=1&cursor=" + page.NextCursor + "&snapshot=" + page.Snapshot)
	if status != http.StatusConflict || !strings.Contains(string(raw), "listing changed") {
		t.Fatalf("changed HTTP status=%d", status)
	}
}

func TestP04PaginationSnapshotScopeAndLegacyCursor(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	ctx := context.Background()
	folder, err := s.Create(ctx, p04Owner, CreateObjectRequest{Kind: KindFolder, Name: "PUBLIC folder"})
	if err != nil {
		t.Fatal(err)
	}
	file, err := s.Create(ctx, p04Owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC root", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{folder.ID, file.ID} {
		if _, err := s.Grant(p04Owner, id, p04Other, "viewer", nil); err != nil {
			t.Fatal(err)
		}
	}
	first, err := s.ListPage(p04Owner, ListOptions{Product: "cloud", Limit: 1, Snapshot: "begin"})
	if err != nil || len(first.Items) != 1 || first.NextCursor != first.Items[0].ID || len(first.Snapshot) != 67 {
		t.Fatalf("first page: %+v %v", first, err)
	}
	if _, err := s.ListPage(p04Other, ListOptions{Product: "cloud", Limit: 1, Cursor: first.NextCursor, Snapshot: first.Snapshot}); !errors.Is(err, ErrListSnapshotChanged) {
		t.Fatalf("cross-account snapshot: %v", err)
	}
	if _, err := s.ListPage(p04Owner, ListOptions{Product: "docs", Limit: 1, Cursor: first.NextCursor, Snapshot: first.Snapshot}); !errors.Is(err, ErrListSnapshotChanged) {
		t.Fatalf("cross-product snapshot: %v", err)
	}
	if _, err := s.ListPage(p04Owner, ListOptions{Product: "cloud", View: "recent", Limit: 1, Cursor: first.NextCursor, Snapshot: first.Snapshot}); !errors.Is(err, ErrListSnapshotChanged) {
		t.Fatalf("different selection snapshot: %v", err)
	}
	if _, err := s.Create(ctx, p04Owner, CreateObjectRequest{Kind: KindFile, ParentID: folder.ID, Name: "PUBLIC child", Content: []byte("PUBLIC child")}); err != nil {
		t.Fatal(err)
	}
	next, err := s.ListPage(p04Owner, ListOptions{Product: "cloud", Limit: 1, Cursor: first.NextCursor, Snapshot: first.Snapshot})
	if err != nil || len(next.Items) != 1 || next.Items[0].ID == first.Items[0].ID || next.Snapshot != first.Snapshot || next.NextCursor != "" {
		t.Fatalf("unrelated folder change: %+v %v", next, err)
	}
	legacy, err := s.ListPage(p04Owner, ListOptions{Product: "cloud", Limit: 1})
	if err != nil || legacy.Snapshot != "" || len(legacy.Items) != 1 || legacy.NextCursor != legacy.Items[0].ID {
		t.Fatalf("legacy first: %+v %v", legacy, err)
	}
	legacyNext, err := s.ListPage(p04Owner, ListOptions{Product: "cloud", Limit: 1, Cursor: legacy.NextCursor})
	if err != nil || len(legacyNext.Items) != 1 || legacyNext.Items[0].ID == legacy.Items[0].ID {
		t.Fatalf("legacy next: %+v %v", legacyNext, err)
	}
}

func TestP04PaginationSnapshotHTTPConflict(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	firstObject := p04File(t, s, p04Owner)
	_ = p04File(t, s, p04Owner)
	server := NewServer(s)
	session := Session{Account: p04Owner, Product: "cloud", Scopes: []string{"files.read"}}
	w := httptest.NewRecorder()
	server.list(w, httptest.NewRequest(http.MethodGet, "/?limit=1&snapshot=begin", nil), session)
	var page ObjectPage
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &page) != nil || len(page.Items) != 1 || page.NextCursor == "" || page.NextCursor != page.Items[0].ID || page.Snapshot == "" {
		t.Fatalf("snapshot first status=%d", w.Code)
	}
	if _, err := s.SetTrash(p04Owner, firstObject.ID, true); err != nil {
		t.Fatal(err)
	}
	w = httptest.NewRecorder()
	server.list(w, httptest.NewRequest(http.MethodGet, "/?limit=1&cursor="+page.NextCursor+"&snapshot="+page.Snapshot, nil), session)
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), "listing changed") {
		t.Fatalf("snapshot conflict status=%d", w.Code)
	}
	w = httptest.NewRecorder()
	server.list(w, httptest.NewRequest(http.MethodGet, "/?snapshot=begin&snapshot=begin", nil), session)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("duplicate snapshot status=%d", w.Code)
	}
}
