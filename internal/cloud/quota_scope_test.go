package cloud

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestP04QuotaRequiresOriginalProductReadScope(t *testing.T) {
	s := testService(t, nil)
	defer s.Close()
	ctx := context.Background()
	for _, obj := range []CreateObjectRequest{
		{Product: "cloud", Kind: KindFile, Name: "PUBLIC cloud", Content: []byte("cloud")},
		{Product: "docs", Kind: KindDoc, Name: "PUBLIC docs", Content: []byte("doc")},
	} {
		if _, err := s.Create(ctx, owner, obj); err != nil {
			t.Fatal(err)
		}
	}
	server := NewServer(s)
	for _, tc := range []struct {
		product, scope string
		want           int
	}{
		{"cloud", "files.read", http.StatusOK},
		{"docs", "documents.read", http.StatusOK},
		{"cloud", "audit.read", http.StatusForbidden},
		{"docs", "audit.read", http.StatusForbidden},
		{"cloud", "files.write", http.StatusForbidden},
		{"docs", "documents.write", http.StatusForbidden},
	} {
		t.Run(tc.product+"/"+tc.scope, func(t *testing.T) {
			token, _, err := s.CreateSession(ctx, testWalletEnvelope(t, s, tc.product, "PUBLIC_QUOTA_"+tc.product+"_"+tc.scope, []string{tc.scope}))
			if err != nil {
				t.Fatal(err)
			}
			r := httptest.NewRequest(http.MethodGet, "/api/v1/quota", nil)
			r.Header.Set("Authorization", "Bearer "+token)
			w := httptest.NewRecorder()
			server.Handler().ServeHTTP(w, r)
			if w.Code != tc.want {
				t.Fatalf("quota status %d, want %d", w.Code, tc.want)
			}
			if tc.want == http.StatusOK {
				if w.Header().Get("Cache-Control") != "no-store" {
					t.Fatal("quota response is cacheable")
				}
				var body struct {
					UsedBytes  int64 `json:"usedBytes"`
					LimitBytes int64 `json:"limitBytes"`
				}
				if err = json.Unmarshal(w.Body.Bytes(), &body); err != nil {
					t.Fatal(err)
				}
				want := int64(5)
				if tc.product == "docs" {
					want = 3
				}
				if body.UsedBytes != want || body.LimitBytes <= 0 {
					t.Fatalf("quota %s: %#v", tc.product, body)
				}
			}
		})
	}
}

func TestP04QuotaUnknownSnapshotDoesNotReportDefiniteUsage(t *testing.T) {
	s := testService(t, nil)
	defer func() { _ = s.Close() }()
	ctx := context.Background()
	token, _, err := s.CreateSession(ctx, testWalletEnvelope(t, s, "cloud", "PUBLIC_QUOTA_UNKNOWN", []string{"files.read"}))
	if err != nil {
		t.Fatal(err)
	}
	server := NewServer(s)
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC directory sync failure") }
	if _, err = s.Create(ctx, owner, CreateObjectRequest{Kind: KindFile, Name: "PUBLIC unknown", Content: []byte("PUBLIC")}); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("original outcome: %v", err)
	}
	if used, limit := s.Quota(owner, "cloud"); used != -1 || limit != -1 {
		t.Fatalf("legacy quota presented unknown as definite: %d %d", used, limit)
	}
	r := httptest.NewRequest(http.MethodGet, "/api/v1/quota", nil)
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	server.Handler().ServeHTTP(w, r)
	if w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), "UNKNOWN") || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unknown usage presented as definite: %d %s", w.Code, w.Body.String())
	}
	if strings.Contains(w.Body.String(), "PUBLIC directory sync failure") {
		t.Fatal("internal persistence cause exposed in quota response")
	}
	cfg := s.cfg
	cfg.stateDirectorySync = nil
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	s, err = New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	server = NewServer(s)
	request := func() *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, "/api/v1/quota", nil)
		r.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		server.Handler().ServeHTTP(w, r)
		return w
	}
	if w = request(); w.Code != http.StatusServiceUnavailable || !strings.Contains(w.Body.String(), "UNKNOWN") {
		t.Fatalf("cold unknown quota: %d %s", w.Code, w.Body.String())
	}
	observation, err := s.ReconcileObjectCommit(ctx)
	if err != nil || observation.Outcome != "COMMITTED" {
		t.Fatalf("original reconciliation: %#v %v", observation, err)
	}
	w = request()
	var body struct {
		UsedBytes int64 `json:"usedBytes"`
	}
	if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &body) != nil || body.UsedBytes != int64(len("PUBLIC")) {
		t.Fatalf("reconciled quota: %d %s", w.Code, w.Body.String())
	}
}

func TestP04QuotaReportsProductUsageAndSharedAccountLimit(t *testing.T) {
	s := testService(t, func(cfg *Config) { cfg.QuotaBytes = 10 })
	defer s.Close()
	ctx := context.Background()
	if _, err := s.Create(ctx, owner, CreateObjectRequest{Product: "cloud", Kind: KindFile, Name: "PUBLIC cloud", Content: []byte("123456")}); err != nil {
		t.Fatal(err)
	}
	token, _, err := s.CreateSession(ctx, testWalletEnvelope(t, s, "docs", "PUBLIC_QUOTA_ACCOUNT_LIMIT", []string{"documents.read"}))
	if err != nil {
		t.Fatal(err)
	}
	server := NewServer(s)
	r := httptest.NewRequest(http.MethodGet, "/api/v1/quota", nil)
	r.Header.Set("Authorization", "Bearer "+token)
	w := httptest.NewRecorder()
	server.Handler().ServeHTTP(w, r)
	var q struct {
		Used  int64  `json:"usedBytes"`
		Limit int64  `json:"limitBytes"`
		Claim string `json:"claim"`
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &q) != nil || q.Used != 0 || q.Limit != 10 || !strings.Contains(q.Claim, "account-wide") {
		t.Fatalf("quota boundary: %d %s", w.Code, w.Body.String())
	}
	_, err = s.Create(ctx, owner, CreateObjectRequest{Product: "docs", Kind: KindDoc, Name: "PUBLIC too large", Content: []byte("abcdef")})
	if err == nil || !strings.Contains(err.Error(), "quota") {
		t.Fatalf("shared limit not applied: %v", err)
	}
	if _, err = s.Create(ctx, owner, CreateObjectRequest{Product: "docs", Kind: KindDoc, Name: "PUBLIC fits", Content: []byte("abcd")}); err != nil {
		t.Fatalf("remaining shared capacity rejected: %v", err)
	}
}
