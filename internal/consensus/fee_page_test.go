package consensus

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	abci "github.com/cometbft/cometbft/abci/types"
)

func TestFeeEventQueryPreservesCommittedDetail(t *testing.T) {
	const lookup = "fee_000000000000000000000002"
	first := BFTFeeEvent{ID: "fee_000000000000000000000001", GrossFeeYNXT: 1}
	want := BFTFeeEvent{ID: lookup, GrossFeeYNXT: 7, RecordedAt: time.Unix(100, 0).UTC()}
	duplicate := want
	duplicate.GrossFeeYNXT++
	app := &Application{committed: CommittedState{Height: 42, FeeEvents: []BFTFeeEvent{first, want, duplicate}}}
	response, err := app.Query(t.Context(), &abci.RequestQuery{Path: "/economics/fees/ " + lookup + " "})
	if err != nil {
		t.Fatal(err)
	}
	if response.Code != 0 || response.Height != 42 || string(response.Key) != lookup {
		t.Fatalf("wrong fee detail envelope: %+v", response)
	}
	var got BFTFeeEvent
	if err := json.Unmarshal(response.Value, &got); err != nil || got != want {
		t.Fatalf("wrong fee detail: %+v, %v", got, err)
	}
	missing, err := app.Query(t.Context(), &abci.RequestQuery{Path: "/economics/fees/fee_ffffffffffffffffffffffff"})
	if err != nil || missing.Code != 1 || missing.Log != "Fee event not found" ||
		missing.Height != 42 || len(missing.Key) != 0 || len(missing.Value) != 0 {
		t.Fatalf("wrong missing fee response: %+v, %v", missing, err)
	}
}

func TestFeeHistoryPageReturnsBoundedCommittedProjection(t *testing.T) {
	const payer = "0x0000000000000000000000000000000000000001"
	const other = "0x0000000000000000000000000000000000000002"
	records := make([]BFTFeeEvent, 4096)
	for i := range records {
		owner := other
		if i%2 == 0 {
			owner = payer
		}
		records[i] = BFTFeeEvent{ID: fmt.Sprintf("fee_%024x", i), Payer: owner, RecordedAt: time.Unix(int64(i+1), 0).UTC()}
	}
	app := Application{committed: CommittedState{Height: 42, FeeEvents: records}}
	query := func(data string) *abci.ResponseQuery {
		t.Helper()
		result, err := app.Query(t.Context(), &abci.RequestQuery{Path: "/economics/fees", Data: []byte(data)})
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	full := query("")
	if full.Code != 0 || len(full.Value) < 1<<20 {
		t.Fatalf("expected full legacy response, code=%d bytes=%d", full.Code, len(full.Value))
	}
	page := query(`{"payer":"` + payer + `","limit":2}`)
	t.Logf("legacy bytes=%d, page bytes=%d", len(full.Value), len(page.Value))
	if page.Code != 0 || page.Height != 42 || len(page.Value) > 2048 {
		t.Fatalf("expected a bounded committed page, code=%d height=%d bytes=%d", page.Code, page.Height, len(page.Value))
	}
	var result struct {
		AsOf    time.Time
		Events  []BFTFeeEvent
		Total   int
		Matched int
	}
	if err := json.Unmarshal(page.Value, &result); err != nil {
		t.Fatal(err)
	}
	if result.Total != len(records) || result.Matched != len(records)/2 || len(result.Events) != 2 ||
		result.Events[0] != records[4092] || result.Events[1] != records[4094] || !result.AsOf.Equal(records[4095].RecordedAt) {
		t.Fatalf("unexpected committed page: %+v", result)
	}
	noMatch := query(`{"payer":"0x0000000000000000000000000000000000000003","limit":1000}`)
	var empty FeeHistoryPage
	if err := json.Unmarshal(noMatch.Value, &empty); err != nil || noMatch.Code != 0 || noMatch.Height != 42 ||
		empty.Total != len(records) || empty.Matched != 0 || empty.Events == nil || len(empty.Events) != 0 ||
		empty.AsOf == nil || !empty.AsOf.Equal(records[len(records)-1].RecordedAt) || empty.NextBefore != "" {
		t.Fatalf("unexpected empty filtered page: %s, %v", noMatch.Value, err)
	}
	for _, input := range []string{`{"limit":0}`, `{"limit":1001}`, `{"limit":2,"payer":"invalid"}`, `{"limit":2} {}`} {
		if got := query(input); got.Code == 0 || len(got.Value) != 0 {
			t.Fatalf("invalid page returned fee data: %s", input)
		}
	}
}

func TestFeeHistoryPageContinuesBeforeMatchingEvent(t *testing.T) {
	const payer = "0x0000000000000000000000000000000000000001"
	const other = "0x0000000000000000000000000000000000000002"
	records := make([]BFTFeeEvent, 6)
	for i, owner := range []string{payer, payer, other, payer, payer, other} {
		records[i] = BFTFeeEvent{ID: fmt.Sprintf("fee_%024x", i), Payer: owner}
	}
	legacy, err := FeeHistory(records[:5], FeeHistoryQuery{Payer: payer, Limit: 2})
	if err != nil || legacy.NextBefore != "" {
		t.Fatalf("legacy response exposed a continuation: %+v, %v", legacy, err)
	}
	query := FeeHistoryQuery{Payer: payer, Limit: 2, Cursor: true}
	first, err := FeeHistory(records[:5], query)
	if err != nil || first.NextBefore != records[3].ID || first.Matched != 4 {
		t.Fatalf("first page: %+v, %v", first, err)
	}
	query.Before = first.NextBefore
	second, err := FeeHistory(records, query)
	if err != nil || second.NextBefore != "" || second.Before != query.Before || second.Total != 6 ||
		second.Matched != 2 || len(second.Events) != 2 || second.Events[0] != records[0] || second.Events[1] != records[1] {
		t.Fatalf("continued page after a new event: %+v, %v", second, err)
	}
	query.Before = records[0].ID
	empty, err := FeeHistory(records, query)
	if err != nil || empty.Total != len(records) || empty.Matched != 0 || empty.NextBefore != "" ||
		empty.Events == nil || len(empty.Events) != 0 {
		t.Fatalf("cursor at the oldest record: %+v, %v", empty, err)
	}
	duplicate := append(append([]BFTFeeEvent(nil), records...), records[1], BFTFeeEvent{ID: records[2].ID, Payer: payer})
	query.Before = records[1].ID
	page, err := FeeHistory(duplicate, query)
	if err != nil || page.Matched != 1 || len(page.Events) != 1 || page.Events[0] != records[0] {
		t.Fatalf("duplicate cursor must use the first occurrence: %+v, %v", page, err)
	}
	query.Before = records[2].ID
	if _, err := FeeHistory(duplicate, query); err != ErrFeeHistoryCursor {
		t.Fatalf("a later matching payer must not replace the first cursor occurrence: %v", err)
	}
	for _, before := range []string{records[2].ID, "fee_ffffffffffffffffffffffff"} {
		query.Before = before
		if _, err := FeeHistory(records, query); err != ErrFeeHistoryCursor {
			t.Fatalf("cursor %s: %v", before, err)
		}
	}
}

func TestFeeHistoryPagePayerDensityDifferential(t *testing.T) {
	const payer = "0x0000000000000000000000000000000000000001"
	const other = "0x0000000000000000000000000000000000000002"
	const n = 2048
	for _, tc := range []struct {
		name            string
		interval, limit int
		cursor          bool
	}{
		{"no-match", n + 1, 1000, false},
		{"one-match", n, 1000, false},
		{"rare-with-cursor", n / 4, 1000, true},
		{"at-initial-capacity", n / 8, 1000, false},
		{"past-initial-capacity", n / 9, 1000, false},
		{"dense", 2, 1000, false},
		{"dense-limit-two", 2, 2, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var matches []BFTFeeEvent
			records := make([]BFTFeeEvent, n)
			for i := range records {
				records[i] = BFTFeeEvent{ID: fmt.Sprintf("fee_%024x", i), Payer: other, RecordedAt: time.Unix(int64(i+1), 0).UTC()}
				if (i+1)%tc.interval == 0 {
					records[i].Payer = payer
					matches = append(matches, records[i])
				}
			}
			query := FeeHistoryQuery{Payer: payer, Limit: tc.limit, Cursor: true}
			if tc.cursor {
				query.Before = matches[len(matches)-1].ID
				matches = matches[:len(matches)-1]
			}
			last := records[n-1].RecordedAt
			expected := FeeHistoryPage{AsOf: &last, Total: n, Matched: len(matches), Before: query.Before, Events: append([]BFTFeeEvent{}, matches[max(0, len(matches)-query.Limit):]...)}
			if len(matches) > query.Limit {
				expected.NextBefore = expected.Events[0].ID
			}
			request, err := json.Marshal(query)
			if err != nil {
				t.Fatal(err)
			}
			want, err := json.Marshal(expected)
			if err != nil {
				t.Fatal(err)
			}
			app := &Application{committed: CommittedState{Height: 2049, FeeEvents: records}}
			got, err := app.Query(t.Context(), &abci.RequestQuery{Path: "/economics/fees", Data: request})
			if err != nil || got.Code != 0 || got.Height != 2049 || !bytes.Equal(want, got.Value) {
				t.Fatalf("response differs from independently selected payer records: %v", err)
			}
			t.Logf("height=%d body=%x", got.Height, sha256.Sum256(got.Value))
			page, err := FeeHistory(records, query)
			if err != nil {
				t.Fatal(err)
			}
			if len(page.Events) > 0 {
				page.Events[0].Payer = "edited"
				again, err := app.Query(t.Context(), &abci.RequestQuery{Path: "/economics/fees", Data: request})
				if err != nil || !bytes.Equal(want, again.Value) {
					t.Fatalf("editing a filtered page changed the history: %v", err)
				}
			}
		})
	}
}
