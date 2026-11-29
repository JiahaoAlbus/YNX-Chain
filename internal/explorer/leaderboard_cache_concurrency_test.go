package explorer

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Recorder.Code defaults to 200 even when a canceled admission writes
// nothing. Record actual writes separately so that outcome cannot masquerade
// as a successful response.
type leaderboardWriteRecorder struct {
	*httptest.ResponseRecorder
	wroteHeader bool
	wroteBody   bool
	headerCount int
}

func (w *leaderboardWriteRecorder) WriteHeader(status int) {
	w.wroteHeader = true
	w.headerCount++
	w.ResponseRecorder.WriteHeader(status)
}

func (w *leaderboardWriteRecorder) Write(data []byte) (int, error) {
	w.wroteBody = true
	return w.ResponseRecorder.Write(data)
}

// Synthetic loopback RPC and indexer; this exercises the actual Explorer HTTP
// handler and cache, without operating a real chain or account.
func TestLeaderboardFreshCacheSurvivesSlowLargerRefresh(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	var releaseOnce sync.Once
	var small, large, indexCalls atomic.Int32
	rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.RawQuery {
		case "limit=10":
			small.Add(1)
		case "limit=100":
			large.Add(1)
			close(entered)
			select {
			case <-release:
			case <-r.Context().Done():
				return
			}
		default:
			t.Errorf("unexpected RPC query %q", r.URL.RawQuery)
			http.Error(w, "bad query", 400)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"accounts":[{"address":"synthetic","balance":7}],"total":1,"ranking":"liquid-ynxt-balance-descending","truthfulStatus":"authoritative-public-ledger-account-ranking"}`)
	}))
	defer rpc.Close()
	index := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { indexCalls.Add(1); http.Error(w, "unused", 500) }))
	defer index.Close()
	service, err := New(Config{RPCURL: rpc.URL, IndexerURL: index.URL})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(NewServer(service).Handler())
	defer server.Close()
	defer releaseOnce.Do(func() { close(release) })
	get := func(limit int) (AccountLeaderboard, error) {
		client := &http.Client{Timeout: 3 * time.Second}
		resp, err := client.Get(fmt.Sprintf("%s/api/accounts?limit=%d", server.URL, limit))
		if err != nil {
			return AccountLeaderboard{}, err
		}
		defer resp.Body.Close()
		if resp.StatusCode != 200 {
			return AccountLeaderboard{}, fmt.Errorf("status %d", resp.StatusCode)
		}
		var data AccountLeaderboard
		err = json.NewDecoder(resp.Body).Decode(&data)
		return data, err
	}
	warm, err := get(10)
	if err != nil || len(warm.Accounts) != 1 {
		t.Fatalf("warm=%+v err=%v", warm, err)
	}
	slow := make(chan error, 1)
	go func() { _, err := get(100); slow <- err }()
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("larger refresh did not start")
	}
	hit := make(chan error, 1)
	go func() {
		got, err := get(10)
		if err == nil && (len(got.Accounts) != 1 || got.Accounts[0].Address != "synthetic" || !got.CheckedAt.Equal(warm.CheckedAt)) {
			err = fmt.Errorf("cached observation changed: %+v", got)
		}
		hit <- err
	}()
	select {
	case err := <-hit:
		if err != nil {
			t.Fatalf("cache hit: %v", err)
		}
	case <-time.After(time.Second):
		releaseOnce.Do(func() { close(release) })
		<-slow
		t.Fatal("valid small cache blocked behind slow larger refresh")
	}
	if small.Load() != 1 || large.Load() != 1 || indexCalls.Load() != 0 {
		t.Fatalf("upstream small=%d large=%d indexer=%d", small.Load(), large.Load(), indexCalls.Load())
	}
	releaseOnce.Do(func() { close(release) })
	if err := <-slow; err != nil {
		t.Fatal(err)
	}
}

func TestLeaderboardColdSingleFlightAndCancelableWaiter(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	var calls, indexCalls atomic.Int32
	rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		once.Do(func() { close(entered) })
		select {
		case <-release:
		case <-r.Context().Done():
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"accounts":[{"address":"synthetic","balance":7}],"total":1,"ranking":"liquid-ynxt-balance-descending","truthfulStatus":"authoritative-public-ledger-account-ranking"}`)
	}))
	defer rpc.Close()
	index := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { indexCalls.Add(1); http.Error(w, "unused", 500) }))
	defer index.Close()
	var releaseOnce sync.Once
	defer releaseOnce.Do(func() { close(release) })
	service, err := New(Config{RPCURL: rpc.URL, IndexerURL: index.URL})
	if err != nil {
		t.Fatal(err)
	}
	handler := NewServer(service).Handler()
	const n = 8
	start := make(chan struct{})
	outcomes := make(chan int, n)
	for i := 0; i < n; i++ {
		go func() {
			<-start
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/accounts?limit=10", nil))
			outcomes <- w.Code
		}()
	}
	close(start)
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("cold refresh did not start")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	canceled := make(chan *leaderboardWriteRecorder, 1)
	go func() {
		w := &leaderboardWriteRecorder{ResponseRecorder: httptest.NewRecorder()}
		handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/accounts?limit=10", nil).WithContext(ctx))
		canceled <- w
	}()
	select {
	case observed := <-canceled:
		if !observed.wroteHeader && !observed.wroteBody {
			// Canceled while awaiting admission; the handler emitted nothing.
		} else {
			var public struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			}
			decoder := json.NewDecoder(strings.NewReader(observed.Body.String()))
			decoder.DisallowUnknownFields()
			decodeErr := decoder.Decode(&public)
			tailErr := decoder.Decode(&struct{}{})
			const expected = "{\"code\":\"leaderboard_unavailable\",\"message\":\"The account leaderboard is temporarily unavailable.\"}\n"
			if observed.Code != http.StatusBadGateway || observed.headerCount != 1 || !observed.wroteBody || decodeErr != nil || tailErr != io.EOF || public.Code != "leaderboard_unavailable" || public.Message != "The account leaderboard is temporarily unavailable." || observed.Body.String() != expected {
				t.Fatalf("canceled status=%d headerCount=%d bodyWritten=%v body=%q decode=%v tail=%v", observed.Code, observed.headerCount, observed.wroteBody, observed.Body.String(), decodeErr, tailErr)
			}
		}
	case <-time.After(time.Second):
		releaseOnce.Do(func() { close(release) })
		t.Fatal("canceled waiter did not return")
	}
	releaseOnce.Do(func() { close(release) })
	for i := 0; i < n; i++ {
		select {
		case code := <-outcomes:
			if code != http.StatusOK {
				t.Fatalf("cold status=%d", code)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("cold waiter did not finish")
		}
	}
	if calls.Load() != 1 || indexCalls.Load() != 0 {
		t.Fatalf("RPC=%d index=%d", calls.Load(), indexCalls.Load())
	}
	// Original behavior returns an already cached page even with a canceled
	// context; the new waiting path does not change that existing fast path.
	page, err := service.AccountLeaderboard(ctx, 10)
	if err != nil || len(page.Accounts) != 1 {
		t.Fatalf("canceled cached page=%+v err=%v", page, err)
	}
}

func TestLeaderboardFailedRefreshAndExpiryKeepCacheContract(t *testing.T) {
	for _, failure := range []string{"bad-ranking", "rpc-and-indexer"} {
		t.Run(failure, func(t *testing.T) {
			var small, large, indexCalls atomic.Int32
			rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.RawQuery {
				case "limit=10":
					small.Add(1)
					w.Header().Set("Content-Type", "application/json")
					_, _ = io.WriteString(w, `{"accounts":[{"address":"synthetic","balance":7}],"total":1,"ranking":"liquid-ynxt-balance-descending","truthfulStatus":"authoritative-public-ledger-account-ranking"}`)
				case "limit=100":
					large.Add(1)
					if failure == "bad-ranking" {
						w.Header().Set("Content-Type", "application/json")
						_, _ = io.WriteString(w, `{"ranking":"bad","truthfulStatus":"untrusted"}`)
					} else {
						http.Error(w, "synthetic upstream failure", 500)
					}
				default:
					t.Errorf("unexpected query %q", r.URL.RawQuery)
					http.Error(w, "bad query", 400)
				}
			}))
			defer rpc.Close()
			index := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				indexCalls.Add(1)
				http.Error(w, "synthetic indexer failure", 500)
			}))
			defer index.Close()
			service, err := New(Config{RPCURL: rpc.URL, IndexerURL: index.URL})
			if err != nil {
				t.Fatal(err)
			}
			initial, err := service.AccountLeaderboard(context.Background(), 10)
			if err != nil {
				t.Fatal(err)
			}
			// Keep the original shallow Account copy contract: changing a
			// returned slice element must not change the cached element.
			initial.Accounts[0].Address = "caller-mutated"
			if _, err := service.AccountLeaderboard(context.Background(), 100); err == nil {
				t.Fatal("expected refresh error")
			}
			cached, err := service.AccountLeaderboard(context.Background(), 5)
			if err != nil || len(cached.Accounts) != 1 || cached.Accounts[0].Address != "synthetic" || !cached.CheckedAt.Equal(initial.CheckedAt) {
				t.Fatalf("old cache=%+v err=%v", cached, err)
			}
			if small.Load() != 1 || large.Load() != 1 {
				t.Fatalf("small=%d large=%d", small.Load(), large.Load())
			}
			wantIndex := int32(0)
			if failure == "rpc-and-indexer" {
				wantIndex = 1
			}
			if indexCalls.Load() != wantIndex {
				t.Fatalf("index calls=%d", indexCalls.Load())
			}
			service.leaderboardMu.Lock()
			service.leaderboardCacheAt = time.Now().Add(-16 * time.Second)
			service.leaderboardMu.Unlock()
			fresh, err := service.AccountLeaderboard(context.Background(), 10)
			if err != nil || len(fresh.Accounts) != 1 || small.Load() != 2 {
				t.Fatalf("expired cache fresh=%+v err=%v small=%d", fresh, err, small.Load())
			}
		})
	}
}

func TestLeaderboardCanceledRefreshDoesNotPublish(t *testing.T) {
	entered := make(chan struct{})
	var small, large atomic.Int32
	rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.RawQuery == "limit=100" {
			if large.Add(1) == 1 {
				close(entered)
				<-r.Context().Done()
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"accounts":[{"address":"new-refresh","balance":9}],"total":1,"ranking":"liquid-ynxt-balance-descending","truthfulStatus":"authoritative-public-ledger-account-ranking"}`)
			return
		}
		small.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"accounts":[{"address":"synthetic","balance":7}],"total":1,"ranking":"liquid-ynxt-balance-descending","truthfulStatus":"authoritative-public-ledger-account-ranking"}`)
	}))
	defer rpc.Close()
	index := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { http.Error(w, "unused", 500) }))
	defer index.Close()
	service, err := New(Config{RPCURL: rpc.URL, IndexerURL: index.URL})
	if err != nil {
		t.Fatal(err)
	}
	first, err := service.AccountLeaderboard(context.Background(), 10)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	result := make(chan error, 1)
	go func() { _, err := service.AccountLeaderboard(ctx, 100); result <- err }()
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("refresh did not start")
	}
	cancel()
	select {
	case err := <-result:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("canceled refresh err=%v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("canceled refresh did not finish")
	}
	cached, err := service.AccountLeaderboard(context.Background(), 10)
	if err != nil || !cached.CheckedAt.Equal(first.CheckedAt) || small.Load() != 1 || large.Load() != 1 {
		t.Fatalf("cached=%+v err=%v small=%d large=%d", cached, err, small.Load(), large.Load())
	}
	service.leaderboardMu.Lock()
	cap := service.leaderboardCacheCap
	flight := service.leaderboardFlight
	service.leaderboardMu.Unlock()
	if cap != 10 || flight != nil {
		t.Fatalf("cap=%d inFlight=%v", cap, flight != nil)
	}
	// A later successful larger refresh becomes the new cache; the completed
	// canceled flight cannot overwrite it or leave its wait channel installed.
	newPage, err := service.AccountLeaderboard(context.Background(), 100)
	if err != nil || len(newPage.Accounts) != 1 || newPage.Accounts[0].Address != "new-refresh" {
		t.Fatalf("later refresh=%+v err=%v", newPage, err)
	}
	newCached, err := service.AccountLeaderboard(context.Background(), 10)
	if err != nil || len(newCached.Accounts) != 1 || newCached.Accounts[0].Address != "new-refresh" || !newCached.CheckedAt.Equal(newPage.CheckedAt) || small.Load() != 1 || large.Load() != 2 {
		t.Fatalf("new cache=%+v err=%v small=%d large=%d", newCached, err, small.Load(), large.Load())
	}
}

func TestLeaderboardFailedRefreshActualHTTPPreservesCache(t *testing.T) {
	for _, kind := range []string{"bad-ranking", "both-unavailable"} {
		t.Run(kind, func(t *testing.T) {
			var small, large, indexCalls atomic.Int32
			rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.RawQuery {
				case "limit=10":
					small.Add(1)
					w.Header().Set("Content-Type", "application/json")
					_, _ = io.WriteString(w, `{"accounts":[{"address":"synthetic","balance":7}],"total":1,"ranking":"liquid-ynxt-balance-descending","truthfulStatus":"authoritative-public-ledger-account-ranking"}`)
				case "limit=100":
					large.Add(1)
					if kind == "bad-ranking" {
						w.Header().Set("Content-Type", "application/json")
						_, _ = io.WriteString(w, `{"ranking":"untrusted-private","truthfulStatus":"untrusted"}`)
					} else {
						http.Error(w, "private RPC failure", 500)
					}
				default:
					http.Error(w, "unexpected", 400)
				}
			}))
			defer rpc.Close()
			index := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				indexCalls.Add(1)
				http.Error(w, "private indexer failure", 500)
			}))
			defer index.Close()
			service, err := New(Config{RPCURL: rpc.URL, IndexerURL: index.URL})
			if err != nil {
				t.Fatal(err)
			}
			handler := NewServer(service).Handler()
			request := func(limit int) *httptest.ResponseRecorder {
				w := httptest.NewRecorder()
				handler.ServeHTTP(w, httptest.NewRequest(http.MethodGet, fmt.Sprintf("/api/accounts?limit=%d", limit), nil))
				return w
			}
			first := request(10)
			var before AccountLeaderboard
			if err := json.Unmarshal(first.Body.Bytes(), &before); err != nil || first.Code != 200 {
				t.Fatalf("first status=%d err=%v", first.Code, err)
			}
			failed := request(100)
			var body map[string]any
			if err := json.Unmarshal(failed.Body.Bytes(), &body); err != nil || failed.Code != http.StatusBadGateway || body["code"] != "leaderboard_unavailable" || strings.Contains(failed.Body.String(), "private") {
				t.Fatalf("failed status=%d body=%s err=%v", failed.Code, failed.Body.String(), err)
			}
			last := request(10)
			var after AccountLeaderboard
			if err := json.Unmarshal(last.Body.Bytes(), &after); err != nil || last.Code != 200 || len(after.Accounts) != 1 || after.Accounts[0].Address != "synthetic" || !after.CheckedAt.Equal(before.CheckedAt) {
				t.Fatalf("after status=%d body=%s err=%v", last.Code, last.Body.String(), err)
			}
			wantIndex := int32(0)
			if kind == "both-unavailable" {
				wantIndex = 1
			}
			if small.Load() != 1 || large.Load() != 1 || indexCalls.Load() != wantIndex {
				t.Fatalf("small=%d large=%d index=%d", small.Load(), large.Load(), indexCalls.Load())
			}
		})
	}
}

// The Service calls Done only after it observes an existing flight. The
// notification proves the waiter reached that branch before cancellation.
type leaderboardObservedContext struct {
	context.Context
	seen chan struct{}
	once sync.Once
}

func (c *leaderboardObservedContext) Done() <-chan struct{} {
	c.once.Do(func() { close(c.seen) })
	return c.Context.Done()
}

func TestLeaderboardFlightWaiterCancelAfterRegistration(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	var releaseOnce, enteredOnce sync.Once
	var rpcCalls, indexCalls atomic.Int32
	rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rpcCalls.Add(1)
		enteredOnce.Do(func() { close(entered) })
		select {
		case <-release:
		case <-r.Context().Done():
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"accounts":[{"address":"synthetic","balance":7}],"total":1,"ranking":"liquid-ynxt-balance-descending","truthfulStatus":"authoritative-public-ledger-account-ranking"}`)
	}))
	defer rpc.Close()
	index := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { indexCalls.Add(1); http.Error(w, "unused", 500) }))
	defer index.Close()
	defer releaseOnce.Do(func() { close(release) })
	service, err := New(Config{RPCURL: rpc.URL, IndexerURL: index.URL})
	if err != nil {
		t.Fatal(err)
	}
	owner := make(chan error, 1)
	go func() { _, err := service.AccountLeaderboard(context.Background(), 10); owner <- err }()
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("owner did not reach RPC")
	}
	service.leaderboardMu.Lock()
	flight := service.leaderboardFlight
	service.leaderboardMu.Unlock()
	if flight == nil {
		t.Fatal("owner did not install flight")
	}
	parent, cancel := context.WithCancel(context.Background())
	defer cancel()
	observed := &leaderboardObservedContext{Context: parent, seen: make(chan struct{})}
	waiter := make(chan error, 1)
	go func() { _, err := service.AccountLeaderboard(observed, 10); waiter <- err }()
	select {
	case <-observed.seen:
	case <-time.After(2 * time.Second):
		t.Fatal("waiter did not reach flight branch")
	}
	cancel()
	select {
	case err := <-waiter:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("waiter err=%v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("registered waiter did not return on cancellation")
	}
	select {
	case err := <-owner:
		t.Fatalf("owner finished before release: %v", err)
	default:
	}
	if rpcCalls.Load() != 1 || indexCalls.Load() != 0 {
		t.Fatalf("unexpected calls rpc=%d index=%d", rpcCalls.Load(), indexCalls.Load())
	}
	releaseOnce.Do(func() { close(release) })
	select {
	case err := <-owner:
		if err != nil {
			t.Fatalf("owner err=%v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("owner did not finish after release")
	}
}
