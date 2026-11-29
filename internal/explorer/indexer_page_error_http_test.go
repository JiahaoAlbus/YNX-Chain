package explorer

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
	"github.com/JiahaoAlbus/YNX-Chain/internal/indexer"
)

// Local synthetic HTTP only. This checks error propagation, not a real
// Indexer, authenticated checkpoint, chain, or v4 pagination qualification.
func TestExplorerPageErrorsHTTP(t *testing.T) {
	for _, path := range []string{"/api/txs?cursor=old", "/api/accounts/Alice/activity?cursor=old"} {
		for _, tc := range []struct {
			name                    string
			upstream, want          int
			contentType, body, code string
			retry                   bool
		}{
			{"invalid", 400, 400, "application/json", `{"code":"invalid_cursor","message":"private"}`, "invalid_cursor", false},
			{"legacy", 400, 400, "application/json; charset=utf-8", `{"code":"legacy_cursor_expired","message":"private"}`, "legacy_cursor_expired", false},
			{"warming", 503, 503, "application/json", `{"code":"snapshot_warming","message":"private"}`, "snapshot_warming", true},
			{"capacity", 503, 503, "application/json", `{"code":"snapshot_capacity_exhausted","message":"private"}`, "snapshot_capacity_exhausted", true},
			{"global_capacity", 503, 503, "application/json", `{"code":"capacity_exhausted","message":"private"}`, "capacity_exhausted", true},
			{"canceled", 503, 503, "application/json", `{"code":"snapshot_canceled","message":"private"}`, "snapshot_canceled", true},
			{"limit", 503, 503, "application/json", `{"code":"snapshot_limit_exceeded","message":"private"}`, "snapshot_limit_exceeded", true},
			{"unavailable", 503, 503, "application/json", `{"code":"snapshot_unavailable","message":"private"}`, "snapshot_unavailable", true},
			{"store", 503, 503, "application/json", `{"code":"store_unavailable","message":"private"}`, "store_unavailable", true},
			{"store_wrong_status", 400, 502, "application/json", `{"code":"store_unavailable","message":"private"}`, "indexer_unavailable", false},
			{"store_extra", 503, 502, "application/json", `{"code":"store_unavailable","message":"private","extra":1}`, "indexer_unavailable", false},
			{"rate", 429, 429, "application/json", `{"code":"rate_limited","message":"private"}`, "rate_limited", true},
			{"wrong_status", 503, 502, "application/json", `{"code":"invalid_cursor","message":"private"}`, "indexer_unavailable", false},
			{"unknown", 503, 502, "application/json", `{"code":"something_else","message":"private"}`, "indexer_unavailable", false},
			{"wrong_media", 400, 502, "text/plain", `{"code":"invalid_cursor","message":"private"}`, "indexer_unavailable", false},
			{"duplicate", 400, 502, "application/json", `{"code":"invalid_cursor","code":"invalid_cursor","message":"private"}`, "indexer_unavailable", false},
			{"trailing", 400, 502, "application/json", `{"code":"invalid_cursor","message":"private"}{}`, "indexer_unavailable", false},
			{"oversize", 400, 502, "application/json", `{"code":"invalid_cursor","message":"` + strings.Repeat("x", 5000) + `"}`, "indexer_unavailable", false},
			{"invalid_utf8", 400, 502, "application/json", `{"code":"invalid_cursor","message":"` + string([]byte{0xff}) + `"}`, "indexer_unavailable", false},
		} {
			t.Run(path+"/"+tc.name, func(t *testing.T) {
				upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
					w.Header().Set("Content-Type", tc.contentType)
					w.WriteHeader(tc.upstream)
					_, _ = w.Write([]byte(tc.body))
				}))
				defer upstream.Close()
				service, err := New(Config{RPCURL: "http://127.0.0.1:1", IndexerURL: upstream.URL})
				if err != nil {
					t.Fatal(err)
				}
				w := httptest.NewRecorder()
				NewServer(service).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
				var body map[string]any
				if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
					t.Fatal(err)
				}
				if w.Code != tc.want || body["code"] != tc.code || strings.Contains(w.Body.String(), "private") {
					t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
				}
				if (w.Header().Get("Retry-After") == "1") != tc.retry {
					t.Fatalf("unexpected retry header %q", w.Header().Get("Retry-After"))
				}
			})
		}
	}
}

func TestExplorerPageErrorDoesNotFollowRedirect(t *testing.T) {
	var redirected atomic.Int32
	destination := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		redirected.Add(1)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"code":"invalid_cursor","message":"private"}`))
	}))
	defer destination.Close()
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, destination.URL, http.StatusFound)
	}))
	defer upstream.Close()
	service, err := New(Config{RPCURL: "http://127.0.0.1:1", IndexerURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/api/txs?cursor=old", "/api/accounts/Alice/activity?cursor=old"} {
		w := httptest.NewRecorder()
		NewServer(service).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		if w.Code != http.StatusBadGateway || redirected.Load() != 0 {
			t.Fatalf("redirect was followed: status=%d destination calls=%d", w.Code, redirected.Load())
		}
	}
}

func TestExplorerPageRetryAfterIsBounded(t *testing.T) {
	for _, tc := range []struct {
		name   string
		values []string
		want   string
	}{
		{"absent", nil, "1"}, {"canonical", []string{"5"}, "5"},
		{"zero", []string{"0"}, "1"}, {"leading_zero", []string{"05"}, "1"},
		{"invalid", []string{"not-a-number"}, "1"}, {"too_long", []string{"999999999999999999999"}, "1"},
		{"above_bound", []string{"3601"}, "1"}, {"duplicate", []string{"5", "6"}, "1"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				for _, value := range tc.values {
					w.Header().Add("Retry-After", value)
				}
				w.WriteHeader(http.StatusServiceUnavailable)
				_, _ = w.Write([]byte(`{"code":"capacity_exhausted","message":"private"}`))
			}))
			defer upstream.Close()
			service, err := New(Config{RPCURL: "http://127.0.0.1:1", IndexerURL: upstream.URL})
			if err != nil {
				t.Fatal(err)
			}
			w := httptest.NewRecorder()
			NewServer(service).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/txs?cursor=old", nil))
			if w.Code != http.StatusServiceUnavailable || w.Header().Get("Retry-After") != tc.want {
				t.Fatalf("status=%d retry=%q", w.Code, w.Header().Get("Retry-After"))
			}
		})
	}
}

func TestExplorerAccountActivityAddressBound(t *testing.T) {
	service, server := accountFlowTestServer(t, nil)
	for _, tc := range []struct{ length, want int }{{256, 200}, {257, 400}} {
		address := strings.Repeat("a", tc.length)
		w := httptest.NewRecorder()
		server.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/accounts/"+address+"/activity", nil))
		if w.Code != tc.want {
			t.Fatalf("length=%d status=%d body=%s", tc.length, w.Code, w.Body.String())
		}
		_, err := service.AccountActivity(t.Context(), address, 25, "")
		if (err == nil) != (tc.want == 200) {
			t.Fatalf("length=%d direct error=%v", tc.length, err)
		}
	}
}

// The source RPC is a local controlled stub. A real Indexer admission gate is
// occupied by /sync, so the Explorer request sees its actual capacity response.
func TestExplorerPageActualIndexerCapacity(t *testing.T) {
	entered, release, done := make(chan struct{}), make(chan struct{}), make(chan error, 1)
	rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		close(entered)
		<-release
		http.Error(w, "synthetic source unavailable", http.StatusServiceUnavailable)
	}))
	defer rpc.Close()
	idx, err := indexer.New(indexer.Config{RPCURL: rpc.URL, StorePath: filepath.Join(t.TempDir(), "index.json")})
	if err != nil {
		t.Fatal(err)
	}
	server, err := indexer.NewServerWithBuildCursorKeyAndLimits(idx, buildinfo.Info{}, bytes.Repeat([]byte("k"), 32), indexer.Limits{MaxConcurrent: 1, MaxRequestsPerSec: 100, QueueWait: 10 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	upstream := httptest.NewServer(server.Handler())
	defer upstream.Close()
	go func() {
		resp, err := http.Post(upstream.URL+"/sync", "application/json", nil)
		if resp != nil {
			resp.Body.Close()
		}
		done <- err
	}()
	defer func() {
		close(release)
		select {
		case <-done:
		case <-time.After(3 * time.Second):
			t.Error("synthetic sync did not stop")
		}
	}()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("synthetic sync did not reach source")
	}
	service, err := New(Config{RPCURL: "http://127.0.0.1:1", IndexerURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/api/txs?cursor=old", "/api/accounts/Alice/activity?cursor=old"} {
		w := httptest.NewRecorder()
		NewServer(service).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
		var body map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
			t.Fatal(err)
		}
		if w.Code != http.StatusServiceUnavailable || body["code"] != "capacity_exhausted" || w.Header().Get("Retry-After") != "1" {
			t.Fatalf("actual indexer capacity: status=%d body=%s", w.Code, w.Body.String())
		}
	}
}

func TestExplorerNonPageIndexerErrorsRemainGeneric(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(`{"code":"snapshot_warming","message":"private"}`))
	}))
	defer upstream.Close()
	service, err := New(Config{RPCURL: "http://127.0.0.1:1", IndexerURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	NewServer(service).Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/blocks/latest?limit=1", nil))
	var body map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if w.Code != http.StatusBadGateway || body["code"] != "indexer_unavailable" || w.Header().Get("Retry-After") != "" || strings.Contains(w.Body.String(), "private") {
		t.Fatalf("non-page route changed: status=%d body=%s", w.Code, w.Body.String())
	}
}
