package bftgateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

type healthObservationTransport struct {
	http.RoundTripper
	deadlines chan time.Time
}

type healthFailedTransport struct{ cause error }

func (transport healthFailedTransport) RoundTrip(*http.Request) (*http.Response, error) {
	return nil, transport.cause
}

func TestGatewayHealthReportsTransportFailureSafely(t *testing.T) {
	for _, tc := range []struct {
		name  string
		cause error
		want  string
	}{
		{"connection", errors.New("fixture transport diagnostic"), "configured CometBFT RPC request failed"},
		{"deadline", context.DeadlineExceeded, "configured CometBFT RPC request timed out"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			gateway, err := New(Config{
				CometRPCURL: "http://127.0.0.1:27757/fixture-rpc",
				HTTPClient:  &http.Client{Transport: healthFailedTransport{cause: tc.cause}},
			})
			if err != nil {
				t.Fatal(err)
			}
			reply := httptest.NewRecorder()
			gateway.Handler().ServeHTTP(reply, httptest.NewRequest(http.MethodGet, "/health", nil))
			var body struct {
				OK                 bool   `json:"ok"`
				Service            string `json:"service"`
				Error              string `json:"error"`
				PublicCutoverReady bool   `json:"publicCutoverReady"`
			}
			if err := json.Unmarshal(reply.Body.Bytes(), &body); err != nil || reply.Code != http.StatusBadGateway ||
				body.OK || body.Service != "ynx-bft-gatewayd" || body.PublicCutoverReady ||
				reply.Header().Get("Cache-Control") != "no-store" {
				t.Fatalf("unexpected health failure contract: HTTP %d, decode: %v", reply.Code, err)
			}
			if body.Error != tc.want {
				t.Errorf("health failure was not reported with the expected public diagnostic %q", tc.want)
			}
		})
	}
}

func (transport healthObservationTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	deadline, _ := req.Context().Deadline()
	transport.deadlines <- deadline
	return transport.RoundTripper.RoundTrip(req)
}

func TestGatewayHealthUsesOneUpstreamBudget(t *testing.T) {
	const statusRPCError, validatorsRPCError = 1, 2
	var height atomic.Int64
	var rpcFailure atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/status":
			if rpcFailure.Load() == statusRPCError {
				w.WriteHeader(http.StatusServiceUnavailable)
				fmt.Fprint(w, `{"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":"upstream unavailable"}}`)
				return
			}
			at := height.Load()
			if at == 0 {
				http.Error(w, "upstream unavailable", http.StatusServiceUnavailable)
				return
			}
			hash := strings.Repeat("a", 64)
			fmt.Fprintf(w, `{"result":{"node_info":{"network":"ynx_6423-1"},"sync_info":{"earliest_block_hash":%q,"earliest_block_height":"1","earliest_block_time":"2026-01-01T00:00:00Z","latest_block_hash":%q,"latest_block_height":"%d","latest_block_time":"2026-01-01T00:00:00Z"}}}`, hash, hash, at)
		case "/validators":
			if rpcFailure.Load() == validatorsRPCError {
				fmt.Fprint(w, `{"jsonrpc":"2.0","id":1,"error":{"code":-32001,"message":"upstream unavailable"}}`)
				return
			}
			fmt.Fprint(w, `{"result":{"validators":[{},{},{},{}]}}`)
		default:
			t.Errorf("unexpected upstream request: %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()

	deadlines := make(chan time.Time, 8)
	gateway, err := New(Config{
		CometRPCURL: upstream.URL,
		HTTPClient: &http.Client{
			Timeout:   2 * time.Second,
			Transport: healthObservationTransport{RoundTripper: upstream.Client().Transport, deadlines: deadlines},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(gateway.Handler())
	defer server.Close()

	for _, step := range []struct {
		name      string
		height    int64
		status    int
		failure   int32
		calls     int
		wantError string
	}{
		{"healthy", 17, http.StatusOK, 0, 2, ""},
		{"unavailable", 0, http.StatusBadGateway, 0, 1, "CometBFT /status returned HTTP 503"},
		{"status-rpc-error", 17, http.StatusBadGateway, statusRPCError, 1, "CometBFT /status RPC error code -32603"},
		{"validators-rpc-error", 17, http.StatusBadGateway, validatorsRPCError, 2, "CometBFT /validators RPC error code -32001"},
		{"recovered", 18, http.StatusOK, 0, 2, ""},
	} {
		t.Run(step.name, func(t *testing.T) {
			height.Store(step.height)
			rpcFailure.Store(step.failure)
			response, err := server.Client().Get(server.URL + "/health")
			if err != nil {
				t.Fatal(err)
			}
			defer response.Body.Close()
			if response.StatusCode != step.status {
				t.Fatalf("HTTP status = %d, want %d", response.StatusCode, step.status)
			}
			var health struct {
				Health
				Error string `json:"error"`
			}
			if err := json.NewDecoder(response.Body).Decode(&health); err != nil {
				t.Fatal(err)
			}
			wantOK := step.status == http.StatusOK
			var wantHeight uint64
			if wantOK {
				wantHeight = uint64(step.height)
			}
			if health.OK != wantOK || health.Height != wantHeight || health.PublicCutoverReady || health.Error != step.wantError {
				t.Fatalf("unexpected health observation: %+v", health)
			}
			if got := response.Header.Get("Cache-Control"); got != "no-store" {
				t.Errorf("Cache-Control = %q, want no-store", got)
			}
			if got := len(deadlines); got != step.calls {
				t.Fatalf("upstream calls = %d, want %d", got, step.calls)
			}
			start := <-deadlines
			if start.IsZero() {
				t.Error("upstream status request had no deadline")
			}
			if step.calls == 2 {
				if next := <-deadlines; !next.Equal(start) {
					t.Errorf("validator request reset upstream deadline from %s to %s", start, next)
				}
			}
		})
	}
}
