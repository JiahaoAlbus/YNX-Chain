package bftgateway

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type activityTestTransport func(*http.Request) (*http.Response, error)

func (f activityTestTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestGatewayAccountActivityAdmissionBounded(t *testing.T) {
	entered := make(chan struct{})
	release := make(chan struct{})
	var releaseOnce sync.Once
	defer releaseOnce.Do(func() { close(release) })
	var calls atomic.Int32
	transport := activityTestTransport(func(*http.Request) (*http.Response, error) {
		calls.Add(1)
		close(entered)
		<-release
		return nil, errors.New("synthetic original transport failure")
	})
	g, err := New(Config{CometRPCURL: "http://127.0.0.1:1", HTTPClient: &http.Client{Transport: transport}, MigrationHeight: 1, MigrationBlockHash: strings.Repeat("a", 64)})
	if err != nil {
		t.Fatal(err)
	}
	other, err := New(Config{CometRPCURL: "http://127.0.0.1:1", MigrationHeight: 1, MigrationBlockHash: strings.Repeat("a", 64)})
	if err != nil {
		t.Fatal(err)
	}
	path := "/accounts/0x" + strings.Repeat("2", 40) + "/activity"
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	first := httptest.NewRecorder()
	done := make(chan struct{})
	go func() {
		defer close(done)
		g.Handler().ServeHTTP(first, httptest.NewRequest(http.MethodGet, path, nil).WithContext(ctx))
	}()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("first request did not reach original transport")
	}
	cancel()
	busy := httptest.NewRecorder()
	g.Handler().ServeHTTP(busy, httptest.NewRequest(http.MethodGet, path, nil))
	var result map[string]string
	if busy.Code != 503 || json.Unmarshal(busy.Body.Bytes(), &result) != nil || result["status"] != "unknown" || result["blocked"] != "busy" || calls.Load() != 1 {
		t.Fatal("cancelled but still running request lost its admission slot", busy.Code, busy.Body.String(), calls.Load())
	}
	select {
	case <-done:
		t.Fatal("original in-process request finished before transport returned")
	default:
	}
	old := httptest.NewRecorder()
	g.Handler().ServeHTTP(old, httptest.NewRequest(http.MethodGet, "/txs?limit=0", nil))
	if old.Code != 400 {
		t.Fatal("old route acquired activity slot", old.Code)
	}
	independent := httptest.NewRecorder()
	other.Handler().ServeHTTP(independent, httptest.NewRequest(http.MethodGet, "/accounts/not-an-address/activity", nil))
	if independent.Code != 400 {
		t.Fatal("other Gateway shares this instance's slot", independent.Code)
	}
	releaseOnce.Do(func() { close(release) })
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("failed original transport did not finish")
	}
	if first.Code != 502 {
		t.Fatal("original first cause did not remain failure", first.Code, first.Body.String())
	}
	after := httptest.NewRecorder()
	g.Handler().ServeHTTP(after, httptest.NewRequest(http.MethodGet, "/accounts/not-an-address/activity", nil))
	if after.Code != 400 {
		t.Fatal("slot not released after handler failure", after.Code, after.Body.String())
	}
}
