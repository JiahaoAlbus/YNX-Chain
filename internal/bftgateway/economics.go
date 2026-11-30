package bftgateway

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"strings"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
)

var feeEventIDPattern = regexp.MustCompile(`^fee_[0-9a-f]{24}$`)

func (g *Gateway) handleEconomicsFees(w http.ResponseWriter, r *http.Request) {
	params := r.URL.Query()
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
	query := consensus.FeeHistoryQuery{Payer: payer, Limit: limit}
	data, _ := json.Marshal(query)
	var raw json.RawMessage
	if err := g.queryABCIJSONWithData(r.Context(), "/economics/fees", data, &raw); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error(), "source": "ynx-consensus-abci", "failure": true})
		return
	}
	page, err := decodeFeeHistory(raw, query)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": "invalid ABCI fee history response", "source": "ynx-consensus-abci", "failure": true})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"schemaVersion": 1, "source": "ynx-consensus-abci", "asOf": page.AsOf, "version": consensus.FeePolicyVersion, "coverage": map[string]any{"total": page.Total, "matched": page.Matched, "returned": len(page.Events), "complete": page.Matched <= limit}, "failure": false, "events": page.Events})
}

func decodeFeeHistory(raw json.RawMessage, query consensus.FeeHistoryQuery) (consensus.FeeHistoryPage, error) {
	var page consensus.FeeHistoryPage
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	// Older nodes ignore the request data and return a bare array or null.
	if len(raw) != 0 && (raw[0] == '[' || string(raw) == "null") {
		var records []consensus.BFTFeeEvent
		if err := decoder.Decode(&records); err != nil {
			return page, err
		}
		return consensus.FeeHistory(records, query), nil
	}
	if err := decoder.Decode(&page); err != nil {
		return page, err
	}
	if page.Events == nil || page.Matched < 0 || page.Total < page.Matched ||
		len(page.Events) != min(page.Matched, query.Limit) ||
		(query.Payer == "" && page.Total != page.Matched) || (page.AsOf == nil) != (page.Total == 0) {
		return page, errors.New("inconsistent fee history counts")
	}
	for _, event := range page.Events {
		if query.Payer != "" && event.Payer != query.Payer {
			return page, errors.New("fee history payer mismatch")
		}
	}
	return page, nil
}

func (g *Gateway) handleEconomicsFee(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !feeEventIDPattern.MatchString(id) {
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
