package bftgateway

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Both servers bind loopback only. The upstream fixture uses the original
// synthetic Application and a synthetic Comet transport; it is not a node or
// independent finality evidence.
func TestGatewayAccountActivityLoopbackHTTP(t *testing.T) {
	t.Run("first_continuation", func(t *testing.T) {
		m := newTransactionHistoryPageFixture(t)
		server := httptest.NewServer(m.gateway.Handler())
		defer server.Close()
		client := &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		defer client.CloseIdleConnections()
		account := "0x" + strings.Repeat("2", 40)
		origin, err := url.Parse(server.URL)
		if err != nil {
			t.Fatal(err)
		}
		path := "/accounts/" + account + "/activity"
		var previous accountActivityPage
		for page := 0; page < 2; page++ {
			reference, e := url.Parse(path)
			if e != nil || reference.IsAbs() || reference.Host != "" || reference.Path != "/accounts/"+account+"/activity" {
				t.Fatal("continuation changed path or origin", path, e)
			}
			response, e := client.Get(origin.ResolveReference(reference).String())
			if e != nil {
				t.Fatal(e)
			}
			body, e := io.ReadAll(io.LimitReader(response.Body, activityMaxResponse+1))
			response.Body.Close()
			if e != nil {
				t.Fatal(e)
			}
			media, _, e := mime.ParseMediaType(response.Header.Get("Content-Type"))
			if e != nil || media != "application/json" || response.Header.Get("Cache-Control") != "no-store" || response.StatusCode != 200 || len(body) > activityMaxResponse {
				t.Fatal("unexpected HTTP account observation", response.Status, media, response.Header, string(body))
			}
			var result accountActivityPage
			if json.Unmarshal(body, &result) != nil || result.Account != account || result.Observation != "configured-rpc-only" || result.Completeness != "unknown" || result.Migration == nil || len(result.Transactions) != 1 || result.NextPageURL == "" {
				t.Fatal("original account observation malformed", string(body))
			}
			if page > 0 && (result.UpperHeight != previous.UpperHeight || result.UpperHash != previous.UpperHash || *result.Migration != *previous.Migration || result.Transactions[0].Hash == previous.Transactions[0].Hash) {
				t.Fatal("relative continuation changed snapshot or repeated original", string(body))
			}
			previous = result
			path = result.NextPageURL
		}
		empty, err := client.Get(server.URL + "/accounts/0x" + strings.Repeat("3", 40) + "/activity")
		if err != nil {
			t.Fatal(err)
		}
		defer empty.Body.Close()
		var emptyPage accountActivityPage
		if empty.StatusCode != 200 || json.NewDecoder(io.LimitReader(empty.Body, activityMaxResponse+1)).Decode(&emptyPage) != nil || len(emptyPage.Transactions) != 0 || emptyPage.NextPageURL == "" || emptyPage.Completeness != "unknown" {
			t.Fatal("empty window falsely became complete", empty.Status)
		}
	})

	t.Run("unknown_oversize", func(t *testing.T) {
		m := newTransactionHistoryPageFixture(t)
		m.mode = "comet-oversize"
		server := httptest.NewServer(m.gateway.Handler())
		defer server.Close()
		client := &http.Client{Timeout: 5 * time.Second}
		defer client.CloseIdleConnections()
		response, err := client.Get(server.URL + "/accounts/0x" + strings.Repeat("2", 40) + "/activity")
		if err != nil {
			t.Fatal(err)
		}
		defer response.Body.Close()
		var body map[string]string
		media, _, err := mime.ParseMediaType(response.Header.Get("Content-Type"))
		if err != nil || media != "application/json" || response.Header.Get("Cache-Control") != "no-store" || response.StatusCode != 502 || json.NewDecoder(io.LimitReader(response.Body, 64<<10)).Decode(&body) != nil || body["status"] != "unknown" || body["blocked"] != "current-page" {
			t.Fatal("oversize was not an explicit unknown HTTP response", response.Status, response.Header, body)
		}
	})

	t.Run("busy_cancel", func(t *testing.T) {
		m := newTransactionHistoryPageFixture(t)
		original := m.gateway.client.httpClient
		base := original.Transport
		if base == nil {
			base = http.DefaultTransport
		}
		entered := make(chan struct{})
		release := make(chan struct{})
		var releaseOnce sync.Once
		var calls atomic.Int32
		transport := activityTestTransport(func(r *http.Request) (*http.Response, error) {
			if calls.Add(1) == 1 {
				close(entered)
				<-release
			}
			return base.RoundTrip(r)
		})
		copyClient := *original
		copyClient.Transport = transport
		m.gateway.client.httpClient = &copyClient
		server := httptest.NewServer(m.gateway.Handler())
		defer server.Close()
		defer releaseOnce.Do(func() { close(release) })
		client := &http.Client{Timeout: 5 * time.Second}
		defer client.CloseIdleConnections()
		ctx, cancel := context.WithCancel(context.Background())
		defer cancel()
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, server.URL+"/accounts/0x"+strings.Repeat("2", 40)+"/activity", nil)
		if err != nil {
			t.Fatal(err)
		}
		finished := make(chan error, 1)
		go func() {
			response, e := client.Do(request)
			if response != nil {
				response.Body.Close()
			}
			finished <- e
		}()
		select {
		case <-entered:
		case <-time.After(3 * time.Second):
			t.Fatal("gateway did not reach original upstream")
		}
		cancel()
		select {
		case e := <-finished:
			if !errors.Is(e, context.Canceled) {
				t.Fatal("client cancellation lost", e)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("client cancellation did not return")
		}
		response, err := client.Get(server.URL + "/accounts/0x" + strings.Repeat("2", 40) + "/activity")
		if err != nil {
			t.Fatal(err)
		}
		var busy map[string]string
		decodeErr := json.NewDecoder(io.LimitReader(response.Body, 64<<10)).Decode(&busy)
		response.Body.Close()
		media, _, mediaErr := mime.ParseMediaType(response.Header.Get("Content-Type"))
		if response.StatusCode != 503 || mediaErr != nil || media != "application/json" || response.Header.Get("Cache-Control") != "no-store" || decodeErr != nil || busy["status"] != "unknown" || busy["blocked"] != "busy" || calls.Load() != 1 {
			t.Fatal("busy gate did not retain running operation", response.Status, response.Header, busy, calls.Load())
		}
		old, err := client.Get(server.URL + "/txs?limit=0")
		if err != nil {
			t.Fatal(err)
		}
		old.Body.Close()
		if old.StatusCode != 400 {
			t.Fatal("old route blocked by activity slot", old.StatusCode)
		}
		releaseOnce.Do(func() { close(release) })
		deadline := time.NewTimer(3 * time.Second)
		defer deadline.Stop()
		ticker := time.NewTicker(time.Millisecond)
		defer ticker.Stop()
		for len(m.gateway.activitySlot) != 0 {
			select {
			case <-deadline.C:
				t.Fatal("slot not released after handler completed")
			case <-ticker.C:
			}
		}
		after, err := client.Get(server.URL + "/accounts/0x" + strings.Repeat("2", 40) + "/activity")
		if err != nil {
			t.Fatal(err)
		}
		defer after.Body.Close()
		var value accountActivityPage
		if after.StatusCode != 200 || json.NewDecoder(io.LimitReader(after.Body, activityMaxResponse+1)).Decode(&value) != nil || value.Completeness != "unknown" || value.NextPageURL == "" {
			t.Fatal("original synthetic route did not recover after cancellation", after.Status)
		}
	})
}
