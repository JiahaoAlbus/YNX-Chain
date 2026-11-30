package bftgateway

import (
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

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
		if err != nil || parsed < 1 || parsed > 1000 {
			writeJSON(w, http.StatusBadRequest, map[string]any{"error": "limit must be between 1 and 1000", "failure": true})
			return
		}
		limit = parsed
	}
	var records []consensus.BFTFeeEvent
	if err := g.queryABCIJSON(r.Context(), "/economics/fees", &records); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"error": err.Error(), "source": "ynx-consensus-abci", "failure": true})
		return
	}
	matched := len(records)
	filtered := records[max(0, len(records)-limit):]
	if payer != "" {
		matched = 0
		filtered = make([]consensus.BFTFeeEvent, 0, min(limit, len(records)))
		for i := len(records) - 1; i >= 0; i-- {
			if records[i].Payer != payer {
				continue
			}
			matched++
			if len(filtered) < limit {
				filtered = append(filtered, records[i])
			}
		}
		slices.Reverse(filtered)
	}
	if filtered == nil {
		filtered = []consensus.BFTFeeEvent{}
	}
	var asOf *time.Time
	if len(records) > 0 {
		value := records[len(records)-1].RecordedAt
		asOf = &value
	}
	writeJSON(w, http.StatusOK, map[string]any{"schemaVersion": 1, "source": "ynx-consensus-abci", "asOf": asOf, "version": consensus.FeePolicyVersion, "coverage": map[string]any{"total": len(records), "matched": matched, "returned": len(filtered), "complete": matched <= limit}, "failure": false, "events": filtered})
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
