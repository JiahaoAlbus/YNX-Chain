package bftgateway

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"sync/atomic"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
)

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
