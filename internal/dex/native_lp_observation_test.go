package dex

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/buildinfo"
)

type lpFixtureAuthorizer struct{ account string }

func (a lpFixtureAuthorizer) Authorize(_ context.Context, proof string, scopes []string) (string, error) {
	if proof != strings.Repeat("p", 120) || len(scopes) != 2 {
		return "", errors.New("rejected")
	}
	return a.account, nil
}

func TestNativeLPObservationAccountScopeAndIncompleteHistory(t *testing.T) {
	first := "0x" + strings.Repeat("1", 40)
	second := "0x" + strings.Repeat("2", 40)
	alias, err := accountaddress.Encode(first)
	if err != nil {
		t.Fatal(err)
	}
	store, err := OpenStore(filepath.Join(t.TempDir(), "state.json"), testSecret)
	if err != nil {
		t.Fatal(err)
	}
	poller := &NativePoller{store: store, snapshot: NativeSnapshot{Source: NativeSnapshotSource, UpdatedAt: time.Now(), Fresh: true, Pools: []nativePool{{ID: "dex_test", TotalShares: 100, Shares: map[string]int64{first: 60, second: 40}}}}}
	server, err := NewServer(store, buildinfo.Info{}, strings.Repeat("i", 32), lpFixtureAuthorizer{alias})
	if err != nil {
		t.Fatal(err)
	}
	server.SetRuntimeBoundary(true, false)
	server.SetTokenProvider(poller)
	request := httptest.NewRequest(http.MethodGet, "/v1/account/lp-balances", nil)
	request.Header.Set("X-YNX-Product-Session-Proof", strings.Repeat("p", 120))
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"shares":"60"`) || strings.Contains(response.Body.String(), second) || !strings.Contains(response.Body.String(), `"historyComplete":false`) {
		t.Fatalf("unexpected account projection: %d %s", response.Code, response.Body.String())
	}
	request = httptest.NewRequest(http.MethodGet, "/v1/account/positions", nil)
	request.Header.Set("X-YNX-Product-Session-Proof", strings.Repeat("p", 120))
	response = httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("unproven history was exposed: %d", response.Code)
	}
	response = httptest.NewRecorder()
	server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/v1/native-snapshot", nil))
	if strings.Contains(response.Body.String(), first) || strings.Contains(response.Body.String(), second) || strings.Contains(response.Body.String(), `"shares"`) {
		t.Fatalf("share map leaked from public snapshot: %s", response.Body.String())
	}
	for _, tc := range []struct {
		name   string
		shares map[string]int64
		total  int64
	}{
		{"missing map", nil, 100}, {"negative", map[string]int64{first: -1, second: 101}, 100},
		{"sum mismatch", map[string]int64{first: 60, second: 39}, 100}, {"duplicate alias", map[string]int64{first: 60, alias: 40}, 100},
	} {
		t.Run(tc.name, func(t *testing.T) {
			poller.mu.Lock()
			poller.snapshot.Pools[0].Shares = tc.shares
			poller.snapshot.Pools[0].TotalShares = tc.total
			poller.mu.Unlock()
			if _, err := poller.NativeLPBalances(alias); err == nil {
				t.Fatal("invalid observation accepted")
			}
		})
	}
}

func TestNativeMarketUsesCurrentObservedPoolNotSyntheticSyncOrder(t *testing.T) {
	store, err := OpenStore(filepath.Join(t.TempDir(), "state.json"), testSecret)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC().Add(-time.Minute)
	pool := nativePool{ID: "dex_test", Asset0: "YNXT", Asset1: "test-asset", Reserve0: 100, Reserve1: 200, FeeBps: 30, TotalShares: 1, UpdatedAt: now, TxHash: "0x" + strings.Repeat("2", 64), BlockHeight: 9, BlockHash: strings.Repeat("a", 64)}
	older := pool
	older.Reserve0, older.Reserve1, older.TxHash = 50, 50, "0x"+strings.Repeat("1", 64)
	if _, err := store.AppendBatch([]Event{nativePoolSyncEvent(pool), nativePoolSyncEvent(older)}); err != nil {
		t.Fatal(err)
	}
	poller := &NativePoller{store: store, snapshot: NativeSnapshot{Source: NativeSnapshotSource, UpdatedAt: time.Now(), Fresh: true, Pools: []nativePool{pool}}}
	server, err := NewServer(store, buildinfo.Info{}, strings.Repeat("i", 32), nil)
	if err != nil {
		t.Fatal(err)
	}
	server.SetRuntimeBoundary(true, false)
	server.SetTokenProvider(poller)
	for _, tc := range []struct{ path, want string }{{"/v1/pools", `"reserve0":"100"`}, {"/v1/prices", `"price0Numerator":"200"`}, {"/v1/transactions", `"items":[]`}, {"/v1/analytics", `"indexedEvents":0`}} {
		response := httptest.NewRecorder()
		server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, tc.path, nil))
		if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), tc.want) {
			t.Fatalf("%s: %d %s", tc.path, response.Code, response.Body.String())
		}
	}
}
