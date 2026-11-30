package bftgateway

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
)

func TestGatewayFeeListPreservesReplyContract(t *testing.T) {
	const cursor = "fee_000000000000000000000001"
	const timestamp = "2026-01-01T00:00:00Z"
	const page = `{"asOf":"` + timestamp + `","events":[{"id":"` + cursor + `","recordedAt":"` + timestamp + `"}],"total":2,"matched":2,"nextBefore":"` + cursor + `"}`
	const legacy = `[{"id":"` + cursor + `","recordedAt":"` + timestamp + `"}]`
	const unavailable = "fee history lookup unavailable"
	const invalidPage = "invalid ABCI fee history response"
	for _, tc := range []struct {
		name, payload, query string
		code                 uint32
		log                  string
		status               int
		message, next        string
		wantTotal            int
	}{
		{"page-with-trailing-space", " \t" + page + "\n", "", 0, "", http.StatusOK, "", cursor, 2},
		{"legacy-list-with-space", " \r\n" + legacy + "\t", "", 0, "", http.StatusOK, "", "", 1},
		{"legacy-empty-null", "  null\t", "", 0, "", http.StatusOK, "", "", 0},
		{"empty-body", "", "", 0, "", http.StatusBadGateway, unavailable, "", 0},
		{"incomplete-json", `{"events":[`, "", 0, "", http.StatusBadGateway, unavailable, "", 0},
		{"extra-json-value", page + " null", "", 0, "", http.StatusBadGateway, unavailable, "", 0},
		{"non-json-trailing-space", page + "\u00a0", "", 0, "", http.StatusBadGateway, unavailable, "", 0},
		{"wrong-type-and-extra-value", "123 null", "", 0, "", http.StatusBadGateway, unavailable, "", 0},
		{"wrong-page-type", "123", "", 0, "", http.StatusBadGateway, invalidPage, "", 0},
		{"unknown-page-field", strings.TrimSuffix(page, "}") + `,"unexpected":false}`, "", 0, "", http.StatusBadGateway, invalidPage, "", 0},
		{"unknown-legacy-event-field", `[{"id":"` + cursor + `","unexpected":false}]`, "", 0, "", http.StatusBadGateway, invalidPage, "", 0},
		{"missing-cursor", "null", "&before=" + cursor, 1, consensus.ErrFeeHistoryCursor.Error(), http.StatusBadRequest, consensus.ErrFeeHistoryCursor.Error(), "", 0},
		{"missing-legacy-cursor", legacy, "&before=fee_000000000000000000000002", 0, "", http.StatusBadRequest, consensus.ErrFeeHistoryCursor.Error(), "", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/abci_query" || r.URL.Query().Get("path") != `"/economics/fees"` {
					t.Errorf("unexpected upstream query: %s", r.URL)
				}
				w.Header().Set("Content-Type", "application/json")
				_, _ = fmt.Fprintf(w, `{"result":{"response":{"code":%d,"log":%q,"value":%q}}}`,
					tc.code, tc.log, base64.StdEncoding.EncodeToString([]byte(tc.payload)))
			}))
			defer upstream.Close()
			gateway, err := New(Config{CometRPCURL: upstream.URL})
			if err != nil {
				t.Fatal(err)
			}
			r := httptest.NewRecorder()
			gateway.Handler().ServeHTTP(r, httptest.NewRequest(http.MethodGet, "/economics/fees?limit=1"+tc.query, nil))
			if r.Code != tc.status {
				t.Fatalf("HTTP status %d, expected %d: %s", r.Code, tc.status, r.Body)
			}
			wantLink := ""
			if tc.next != "" {
				wantLink = "</economics/fees?before=" + tc.next + `&limit=1>; rel="next"`
			}
			if link := r.Header().Get("Link"); link != wantLink {
				t.Fatalf("Link = %q, want %q", link, wantLink)
			}
			var result struct {
				Failure    bool
				Error      string
				Source     string
				NextBefore string
				Events     []consensus.BFTFeeEvent
				Coverage   struct{ Total int }
			}
			if err := json.Unmarshal(r.Body.Bytes(), &result); err != nil {
				t.Fatal(err)
			}
			if result.Error != tc.message || result.Failure != (tc.status != http.StatusOK) {
				t.Fatalf("response error contract changed: %s", r.Body)
			}
			if tc.status == http.StatusOK {
				if result.Source != "ynx-consensus-abci" || result.Events == nil || result.NextBefore != tc.next ||
					result.Coverage.Total != tc.wantTotal || len(result.Events) != min(1, tc.wantTotal) ||
					(len(result.Events) > 0 && result.Events[0].ID != cursor) {
					t.Fatalf("response page contract changed: %s", r.Body)
				}
			}
			t.Logf("http=%d content-type=%q sha256=%x", r.Code, r.Header().Get("Content-Type"), sha256.Sum256(r.Body.Bytes()))
		})
	}
}
