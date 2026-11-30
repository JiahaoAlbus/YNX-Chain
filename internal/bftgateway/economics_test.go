package bftgateway

import (
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
)

func TestGatewayFeeListReportsUnavailable(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "temporarily unavailable", http.StatusServiceUnavailable)
	}))
	defer upstream.Close()
	gateway, err := New(Config{CometRPCURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	gateway.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/economics/fees?limit=2", nil))
	var body struct {
		Error   string
		Source  string
		Failure bool
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if response.Code != http.StatusBadGateway || body.Error != "fee history lookup unavailable" ||
		body.Source != "ynx-consensus-abci" || !body.Failure {
		t.Fatalf("unexpected upstream failure response (HTTP %d): %+v", response.Code, body)
	}
}

func TestGatewayFeeListRejectsPageThatIgnoredCursor(t *testing.T) {
	const cursor = "fee_000000000000000000000001"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		want := "0x" + hex.EncodeToString([]byte(`{"limit":1,"before":"`+cursor+`","cursor":true}`))
		if r.URL.Query().Get("data") != want {
			t.Errorf("missing cursor in ABCI request")
		}
		value := base64.StdEncoding.EncodeToString([]byte(`{"asOf":null,"events":[],"total":0,"matched":0}`))
		fmt.Fprintf(w, `{"result":{"response":{"value":%q}}}`, value)
	}))
	defer upstream.Close()
	gateway, err := New(Config{CometRPCURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	recorder := httptest.NewRecorder()
	gateway.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/economics/fees?limit=1&before="+cursor, nil))
	if recorder.Code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502: %s", recorder.Code, recorder.Body)
	}
}

func TestGatewayFeeListConsumesBoundedPage(t *testing.T) {
	const payer = "0x0000000000000000000000000000000000000001"
	at := time.Unix(100, 0).UTC()
	page := consensus.FeeHistoryPage{AsOf: &at, Total: 4096, Matched: 2048, Events: []consensus.BFTFeeEvent{{ID: "record", Payer: payer}}}
	for _, tc := range []struct {
		name string
		page consensus.FeeHistoryPage
		code int
	}{
		{"valid", page, http.StatusOK},
		{"missing-events", consensus.FeeHistoryPage{AsOf: &at, Total: 1, Matched: 1}, http.StatusBadGateway},
		{"wrong-payer", consensus.FeeHistoryPage{AsOf: &at, Total: 1, Matched: 1, Events: []consensus.BFTFeeEvent{{ID: "other"}}}, http.StatusBadGateway},
	} {
		t.Run(tc.name, func(t *testing.T) {
			raw, err := json.Marshal(tc.page)
			if err != nil {
				t.Fatal(err)
			}
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				want := "0x" + hex.EncodeToString([]byte(`{"payer":"`+payer+`","limit":1,"cursor":true}`))
				if r.URL.Path != "/abci_query" || r.URL.Query().Get("path") != `"/economics/fees"` || r.URL.Query().Get("data") != want {
					t.Errorf("unexpected ABCI page request: %s", r.URL)
				}
				fmt.Fprintf(w, `{"result":{"response":{"value":%q}}}`, base64.StdEncoding.EncodeToString(raw))
			}))
			defer upstream.Close()
			gateway, err := New(Config{CometRPCURL: upstream.URL})
			if err != nil {
				t.Fatal(err)
			}
			recorder := httptest.NewRecorder()
			gateway.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/economics/fees?limit=1&payer="+payer, nil))
			if recorder.Code != tc.code {
				t.Fatalf("status = %d, want %d: %s", recorder.Code, tc.code, recorder.Body)
			}
			if tc.code == http.StatusOK {
				var result struct {
					Events   []consensus.BFTFeeEvent
					Coverage struct {
						Total, Matched, Returned int
						Complete                 bool
					}
				}
				if err := json.Unmarshal(recorder.Body.Bytes(), &result); err != nil {
					t.Fatal(err)
				}
				if !reflect.DeepEqual(result.Events, page.Events) || result.Coverage.Total != 4096 ||
					result.Coverage.Matched != 2048 || result.Coverage.Returned != 1 || result.Coverage.Complete {
					t.Fatalf("unexpected HTTP fee page: %+v", result)
				}
			}
		})
	}
}

func TestGatewayFeeDetailDistinguishesMissingFromUnavailable(t *testing.T) {
	const id = "fee_000000000000000000000001"
	valid, err := json.Marshal(consensus.BFTFeeEvent{ID: id, PolicyVersion: consensus.FeePolicyVersion})
	if err != nil {
		t.Fatal(err)
	}
	value := base64.StdEncoding.EncodeToString(valid)
	for _, tc := range []struct {
		name, raw        string
		upstream, status int
	}{
		{"available", fmt.Sprintf(`{"result":{"response":{"value":%q}}}`, value), http.StatusOK, http.StatusOK},
		{"missing", `{"result":{"response":{"code":1,"log":"Fee event not found"}}}`, http.StatusOK, http.StatusNotFound},
		{"different-application-error", `{"result":{"response":{"code":1,"log":"Fee history unavailable"}}}`, http.StatusOK, http.StatusBadGateway},
		{"http-unavailable", `{"error":{"code":-32603,"message":"unavailable"}}`, http.StatusServiceUnavailable, http.StatusBadGateway},
		{"malformed-payload", `{"result":{"response":{"value":"!"}}}`, http.StatusOK, http.StatusBadGateway},
	} {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Query().Get("path") != `"/economics/fees/`+id+`"` {
					t.Errorf("unexpected upstream request %s", r.URL)
				}
				w.WriteHeader(tc.upstream)
				fmt.Fprint(w, tc.raw)
			}))
			defer upstream.Close()
			gateway, err := New(Config{CometRPCURL: upstream.URL})
			if err != nil {
				t.Fatal(err)
			}
			recorder := httptest.NewRecorder()
			gateway.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/economics/fees/"+id, nil))
			if recorder.Code != tc.status {
				t.Fatalf("status = %d, want %d: %s", recorder.Code, tc.status, recorder.Body)
			}
			var result struct {
				Error   string
				Failure bool
				Event   consensus.BFTFeeEvent
			}
			if err := json.Unmarshal(recorder.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
			if tc.status == http.StatusOK {
				if result.Failure || result.Event.ID != id {
					t.Fatalf("unexpected fee record: %+v", result)
				}
			} else {
				want := "fee event lookup unavailable"
				if tc.status == http.StatusNotFound {
					want = "fee event not found"
				}
				if !result.Failure || result.Error != want {
					t.Fatalf("unexpected fee lookup error: %+v", result)
				}
			}
		})
	}
}

func TestGatewayFeeListValidatesAndKeepsNewestMatches(t *testing.T) {
	const payer = "0x0000000000000000000000000000000000000001"
	const other = "0x0000000000000000000000000000000000000002"
	now := time.Unix(100, 0).UTC()
	records := []consensus.BFTFeeEvent{
		{ID: "first", Payer: payer, RecordedAt: now},
		{ID: "second", Payer: payer, RecordedAt: now.Add(time.Second)},
		{ID: "third", Payer: other, RecordedAt: now.Add(2 * time.Second)},
		{ID: "fourth", Payer: payer, RecordedAt: now.Add(3 * time.Second)},
		{ID: "last", Payer: other, RecordedAt: now.Add(4 * time.Second)},
	}
	payload, err := json.Marshal(records)
	if err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int64
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/abci_query" || r.URL.Query().Get("path") != `"/economics/fees"` {
			t.Errorf("unexpected upstream request %s", r.URL)
		}
		fmt.Fprintf(w, `{"result":{"response":{"value":%q}}}`, base64.StdEncoding.EncodeToString(payload))
	}))
	defer upstream.Close()
	gateway, err := New(Config{CometRPCURL: upstream.URL})
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(gateway.Handler())
	defer server.Close()

	for _, tc := range []struct {
		name, query string
		codes       int
		calls       int64
		matched     int
		ids         []string
	}{
		{"invalid-payer", "?payer=invalid", http.StatusBadRequest, 0, 0, nil},
		{"invalid-limit", "?limit=1001", http.StatusBadRequest, 0, 0, nil},
		{"malformed-limit-encoding", "?limit=%", http.StatusBadRequest, 0, 0, nil},
		{"malformed-payer-encoding", "?limit=2&payer=%Q0", http.StatusBadRequest, 0, 0, nil},
		{"malformed-cursor-encoding", "?limit=2&before=%", http.StatusBadRequest, 0, 0, nil},
		{"newest-matching", "?payer=" + payer + "&limit=2", http.StatusOK, 1, 3, []string{"second", "fourth"}},
		{"all-matching", "?payer=" + other + "&limit=2", http.StatusOK, 1, 2, []string{"third", "last"}},
		{"unfiltered", "?limit=2", http.StatusOK, 1, 5, []string{"fourth", "last"}},
		{"no-match", "?payer=0x0000000000000000000000000000000000000003", http.StatusOK, 1, 0, []string{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			before := calls.Load()
			response, err := server.Client().Get(server.URL + "/economics/fees" + tc.query)
			if err != nil {
				t.Fatal(err)
			}
			defer response.Body.Close()
			if got := calls.Load() - before; got != tc.calls || response.StatusCode != tc.codes {
				t.Errorf("HTTP status %d and %d upstream calls, want %d and %d", response.StatusCode, got, tc.codes, tc.calls)
			}
			if tc.codes != http.StatusOK {
				if strings.HasPrefix(tc.name, "malformed-") {
					var body struct {
						Error   string
						Failure bool
					}
					if err := json.NewDecoder(response.Body).Decode(&body); err != nil || body.Error != "invalid fee history query" || !body.Failure {
						t.Fatalf("unexpected query error response: %+v (%v)", body, err)
					}
				}
				return
			}
			var body struct {
				AsOf     time.Time
				Events   []consensus.BFTFeeEvent
				Coverage struct {
					Total, Matched, Returned int
					Complete                 bool
				}
			}
			if err := json.NewDecoder(response.Body).Decode(&body); err != nil {
				t.Fatal(err)
			}
			if body.Events == nil {
				t.Fatal("events must be an array, even when empty")
			}
			ids := make([]string, 0, len(body.Events))
			for _, event := range body.Events {
				ids = append(ids, event.ID)
			}
			if !reflect.DeepEqual(ids, tc.ids) || body.Coverage.Total != len(records) ||
				body.Coverage.Matched != tc.matched || body.Coverage.Returned != len(tc.ids) ||
				body.Coverage.Complete != (tc.matched == len(tc.ids)) || !body.AsOf.Equal(records[len(records)-1].RecordedAt) {
				t.Fatalf("unexpected fee list: ids=%v coverage=%+v asOf=%v", ids, body.Coverage, body.AsOf)
			}
		})
	}
}
