package bftgateway

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
)

// Keep the field order of the original map-based JSON response.
type feeHistoryReply struct {
	AsOf          *time.Time              `json:"asOf"`
	Coverage      feeHistoryCoverage      `json:"coverage"`
	Events        []consensus.BFTFeeEvent `json:"events"`
	Failure       bool                    `json:"failure"`
	NextBefore    string                  `json:"nextBefore,omitempty"`
	SchemaVersion int                     `json:"schemaVersion"`
	Source        string                  `json:"source"`
	Version       int                     `json:"version"`
}

type feeHistoryCoverage struct {
	Complete bool `json:"complete"`
	Matched  int  `json:"matched"`
	Returned int  `json:"returned"`
	Total    int  `json:"total"`
}

func (g *Gateway) handleEconomicsFees(w http.ResponseWriter, r *http.Request) {
	params, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid fee history query", "failure": true})
		return
	}
	payer := strings.ToLower(strings.TrimSpace(params.Get("payer")))
	if payer != "" && !consensus.IsNativeAddress(payer) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "payer must be a canonical lowercase account address", "failure": true})
		return
	}
	limit := 100
	if raw := strings.TrimSpace(params.Get("limit")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > consensus.MaxFeeHistoryPageSize {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "limit must be between 1 and 1000", "failure": true})
			return
		}
		limit = parsed
	}
	before := strings.TrimSpace(params.Get("before"))
	if before != "" && !consensus.IsFeeEventID(before) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "canonical fee event cursor is required", "failure": true})
		return
	}
	query := consensus.FeeHistoryQuery{Payer: payer, Limit: limit, Before: before, Cursor: true}
	data, _ := json.Marshal(query)
	raw, err := g.queryABCIValue(r.Context(), "/economics/fees", data)
	if err != nil {
		var queryErr *abciQueryError
		if before != "" && errors.As(err, &queryErr) && queryErr.code == 1 && queryErr.log == consensus.ErrFeeHistoryCursor.Error() {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": queryErr.log, "failure": true})
			return
		}
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": "fee history lookup unavailable", "source": "ynx-consensus-abci", "failure": true})
		return
	}
	page, err := decodeFeeHistory(raw, query)
	if errors.Is(err, errFeeHistorySyntax) {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": "fee history lookup unavailable", "source": "ynx-consensus-abci", "failure": true})
		return
	}
	if errors.Is(err, consensus.ErrFeeHistoryCursor) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": err.Error(), "failure": true})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": "invalid ABCI fee history response", "source": "ynx-consensus-abci", "failure": true})
		return
	}
	result := feeHistoryReply{
		AsOf: page.AsOf,
		Coverage: feeHistoryCoverage{
			Complete: page.Matched <= limit,
			Matched:  page.Matched,
			Returned: len(page.Events),
			Total:    page.Total,
		},
		Events:        page.Events,
		NextBefore:    page.NextBefore,
		SchemaVersion: 1,
		Source:        "ynx-consensus-abci",
		Version:       consensus.FeePolicyVersion,
	}
	if page.NextBefore != "" {
		next := url.Values{"before": {page.NextBefore}, "limit": {strconv.Itoa(query.Limit)}}
		if query.Payer != "" {
			next.Set("payer", query.Payer)
		}
		w.Header().Set("Link", `</economics/fees?`+next.Encode()+`>; rel="next"`)
	}
	writeJSON(w, http.StatusOK, result)
}

var errFeeHistorySyntax = errors.New("malformed fee history JSON")

func decodeFeeHistory(raw []byte, query consensus.FeeHistoryQuery) (consensus.FeeHistoryPage, error) {
	const jsonSpace = " \t\r\n"
	raw = bytes.Trim(raw, jsonSpace)
	var page consensus.FeeHistoryPage
	var records *[]consensus.BFTFeeEvent
	var target any = &page
	// Older nodes ignore the request data and return a bare array or null.
	if len(raw) != 0 && (raw[0] == '[' || bytes.Equal(raw, []byte("null"))) {
		records = new([]consensus.BFTFeeEvent)
		target = records
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		// Only failures need a syntax-only scan to keep transport and
		// structurally invalid pages in their original HTTP error categories.
		if !json.Valid(raw) {
			return page, errFeeHistorySyntax
		}
		return page, err
	}
	if len(bytes.Trim(raw[decoder.InputOffset():], jsonSpace)) != 0 {
		return page, errFeeHistorySyntax
	}
	if records != nil {
		return consensus.FeeHistory(*records, query)
	}
	if page.Before != query.Before || page.Events == nil || page.Matched < 0 || page.Total < page.Matched ||
		len(page.Events) != min(page.Matched, query.Limit) ||
		(query.Before != "" && page.Total <= page.Matched) ||
		(query.Before == "" && query.Payer == "" && page.Total != page.Matched) || (page.AsOf == nil) != (page.Total == 0) {
		return page, errors.New("inconsistent fee history counts")
	}
	if page.NextBefore != "" && (page.Matched <= query.Limit || page.NextBefore == query.Before ||
		!consensus.IsFeeEventID(page.NextBefore) || page.NextBefore != page.Events[0].ID) {
		return page, errors.New("inconsistent fee history continuation")
	}
	for _, event := range page.Events {
		if (query.Payer != "" && event.Payer != query.Payer) || (query.Before != "" && event.ID == query.Before) {
			return page, errors.New("fee history payer or cursor mismatch")
		}
	}
	return page, nil
}

func (g *Gateway) handleEconomicsFee(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !consensus.IsFeeEventID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "canonical fee event ID is required", "failure": true})
		return
	}
	var record consensus.BFTFeeEvent
	if err := g.queryABCIJSON(r.Context(), "/economics/fees/"+id, &record); err != nil {
		status, message := http.StatusBadGateway, "fee event lookup unavailable"
		var queryErr *abciQueryError
		if errors.As(err, &queryErr) && queryErr.code == 1 && queryErr.log == "Fee event not found" {
			status, message = http.StatusNotFound, "fee event not found"
		}
		writeJSON(w, status, map[string]any{"error": message, "source": "ynx-consensus-abci", "failure": true})
		return
	}
	if record.ID != id {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": "ABCI fee event ID mismatch", "source": "ynx-consensus-abci", "failure": true})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"schemaVersion": 1, "source": "ynx-consensus-abci", "asOf": record.RecordedAt, "version": record.PolicyVersion, "coverage": "exact", "failure": false, "event": record})
}
