package consensus

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strconv"
	"time"

	abci "github.com/cometbft/cometbft/abci/types"
)

const MaxFeeHistoryPageSize = 1000

var feeEventIDPattern = regexp.MustCompile(`^fee_[0-9a-f]{24}$`)

func IsFeeEventID(id string) bool { return feeEventIDPattern.MatchString(id) }

func queryFeeHistory(height int64, events []BFTFeeEvent, data []byte) (*abci.ResponseQuery, error) {
	response := &abci.ResponseQuery{Code: abci.CodeTypeOK, Height: height}
	if len(data) != 0 {
		var query FeeHistoryQuery
		if len(data) > 160 || json.Unmarshal(data, &query) != nil ||
			query.Limit < 1 || query.Limit > MaxFeeHistoryPageSize || (query.Payer != "" && !IsNativeAddress(query.Payer)) ||
			(query.Before != "" && !IsFeeEventID(query.Before)) {
			response.Code, response.Log = 1, "invalid fee history page query"
			return response, nil
		}
		page, err := FeeHistory(events, query)
		if err != nil {
			response.Code, response.Log = 1, err.Error()
			return response, nil
		}
		response.Value, err = json.Marshal(page)
		return response, err
	}
	response.Value, _ = json.Marshal(events)
	return response, nil
}

func queryFeeEvent(response *abci.ResponseQuery, id string, events []BFTFeeEvent) (*abci.ResponseQuery, error) {
	for i := range events {
		if events[i].ID == id {
			payload, err := json.Marshal(events[i])
			if err != nil {
				return nil, err
			}
			response.Key, response.Value = []byte(id), payload
			return response, nil
		}
	}
	response.Code, response.Log = 1, "Fee event not found"
	return response, nil
}

var ErrFeeHistoryCursor = errors.New("fee history cursor does not match an event for this filter")

type FeeHistoryQuery struct {
	Payer  string `json:"payer,omitempty"`
	Limit  int    `json:"limit"`
	Before string `json:"before,omitempty"`
	Cursor bool   `json:"cursor,omitempty"`
}

type FeeHistoryPage struct {
	AsOf       *time.Time    `json:"asOf"`
	Events     []BFTFeeEvent `json:"events"`
	Total      int           `json:"total"`
	Matched    int           `json:"matched"`
	Before     string        `json:"before,omitempty"`
	NextBefore string        `json:"nextBefore,omitempty"`
}

// FeeHistory projects the newest matching events before the cursor in their
// original order. The caller validates the query limit.
func FeeHistory(records []BFTFeeEvent, query FeeHistoryQuery) (FeeHistoryPage, error) {
	page := FeeHistoryPage{Total: len(records), Before: query.Before}
	if len(records) != 0 {
		at := records[len(records)-1].RecordedAt
		page.AsOf = &at
	}
	if query.Before != "" {
		// Keep the first match even if a supplied history repeats an ID.
		index := 0
		for index < len(records) && records[index].ID != query.Before {
			index++
		}
		if index == len(records) || (query.Payer != "" && records[index].Payer != query.Payer) {
			return FeeHistoryPage{}, ErrFeeHistoryCursor
		}
		records = records[:index]
	}
	page.Matched = len(records)
	if query.Payer == "" {
		page.Events = records[max(0, len(records)-query.Limit):]
		if page.Events == nil {
			page.Events = []BFTFeeEvent{}
		}
	} else {
		page.Matched = 0
		last := len(records) - 1
		for last >= 0 && records[last].Payer != query.Payer {
			last--
		}
		if last < 0 {
			page.Events = []BFTFeeEvent{}
			return page, nil
		}
		capacity := min(query.Limit, last+1)
		// Small payer histories need only a few records. Reserve the full
		// page only when actual matches outgrow the initial capacity.
		page.Events = make([]BFTFeeEvent, 0, min(capacity, 8))
		for i := last; i >= 0; i-- {
			if records[i].Payer == query.Payer {
				page.Matched++
				if len(page.Events) < query.Limit {
					if len(page.Events) == cap(page.Events) {
						expanded := make([]BFTFeeEvent, len(page.Events), capacity)
						copy(expanded, page.Events)
						page.Events = expanded
					}
					page.Events = append(page.Events, records[i])
				}
			}
		}
		slices.Reverse(page.Events)
	}
	if (query.Cursor || query.Before != "") && page.Matched > query.Limit && IsFeeEventID(page.Events[0].ID) {
		page.NextBefore = page.Events[0].ID
	}
	return page, nil
}

const (
	FeePolicyVersion               = 1
	FixedFeeSource                 = "ynx-consensus-fixed-fee-v1"
	EthereumLegacyGasFeeSource     = "ethereum-legacy-gas-v1"
	EthereumAccessListGasFeeSource = "ethereum-access-list-gas-v1"
	EthereumDynamicFeeGasFeeSource = "ethereum-dynamic-fee-zero-base-v1"
	PQEthereumGasFeeSource         = "ynx-pq-ethereum-abci-integer-gas-v1"
)

// BFTFeeEvent makes the current fixed-fee behavior explicit. BurnYNXT is zero
// until a governance-approved policy migration activates a burn mechanism.
type BFTFeeEvent struct {
	ID              string    `json:"id"`
	PolicyVersion   int       `json:"policyVersion"`
	TxHash          string    `json:"txHash"`
	TransactionType string    `json:"transactionType"`
	Payer           string    `json:"payer"`
	Recipient       string    `json:"recipient"`
	GrossFeeYNXT    int64     `json:"grossFeeYnxt"`
	BurnYNXT        int64     `json:"burnYnxt"`
	ValidatorYNXT   int64     `json:"validatorYnxt"`
	ProviderYNXT    int64     `json:"providerYnxt"`
	ProtocolYNXT    int64     `json:"protocolYnxt"`
	TreasuryYNXT    int64     `json:"treasuryYnxt"`
	Sponsored       bool      `json:"sponsored"`
	Source          string    `json:"source"`
	BlockHeight     int64     `json:"blockHeight"`
	RecordedAt      time.Time `json:"recordedAt"`
	AuditHash       string    `json:"auditHash"`
}

func newCurrentFeeEvent(txHash, txType, payer, recipient string, fee, height int64, blockTime time.Time) BFTFeeEvent {
	return newFeeEvent(txHash, txType, payer, recipient, fee, FixedFeeSource, height, blockTime)
}

func newEthereumGasFeeEvent(txHash, txType, payer, recipient string, fee, height int64, blockTime time.Time) BFTFeeEvent {
	source := EthereumLegacyGasFeeSource
	if txType == EthereumAccessListTransferType {
		source = EthereumAccessListGasFeeSource
	} else if txType == EthereumDynamicFeeTransferType {
		source = EthereumDynamicFeeGasFeeSource
	} else if txType == PQEthereumValueType {
		source = PQEthereumGasFeeSource
	}
	return newFeeEvent(txHash, txType, payer, recipient, fee, source, height, blockTime)
}

func newFeeEvent(txHash, txType, payer, recipient string, fee int64, source string, height int64, blockTime time.Time) BFTFeeEvent {
	if height < 1 {
		height = 1
	}
	if blockTime.IsZero() {
		blockTime = time.Unix(height, 0).UTC()
	}
	sum := sha256.Sum256([]byte("YNX_FEE_EVENT_V1\x00" + txHash))
	event := BFTFeeEvent{ID: "fee_" + hex.EncodeToString(sum[:12]), PolicyVersion: FeePolicyVersion, TxHash: txHash, TransactionType: txType, Payer: payer, Recipient: recipient, GrossFeeYNXT: fee, ValidatorYNXT: fee, Source: source, BlockHeight: height, RecordedAt: blockTime.UTC()}
	event.AuditHash = feeEventAuditHash(event)
	return event
}

func feeEventAuditHash(event BFTFeeEvent) string {
	// Keep the V1 byte contract while avoiding variadic formatting and a
	// formatted string allocation for every historical event on validation.
	// Larger fields still grow normally; this is not a record-size restriction.
	var buffer [768]byte
	payload := append(buffer[:0], "YNX_FEE_EVENT_AUDIT_V1\x00"...)
	text := func(value string) { payload = append(payload, value...); payload = append(payload, 0) }
	number := func(value int64) { payload = strconv.AppendInt(payload, value, 10); payload = append(payload, 0) }
	text(event.ID)
	number(int64(event.PolicyVersion))
	text(event.TxHash)
	text(event.TransactionType)
	text(event.Payer)
	text(event.Recipient)
	number(event.GrossFeeYNXT)
	number(event.BurnYNXT)
	number(event.ValidatorYNXT)
	number(event.ProviderYNXT)
	number(event.ProtocolYNXT)
	number(event.TreasuryYNXT)
	payload = strconv.AppendBool(payload, event.Sponsored)
	payload = append(payload, 0)
	text(event.Source)
	number(event.BlockHeight)
	payload = event.RecordedAt.UTC().AppendFormat(payload, time.RFC3339Nano)
	sum := sha256.Sum256(payload)
	return hex.EncodeToString(sum[:])
}
