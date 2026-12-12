package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/receipt"
)

const transactionIndexPath = "/txs?page=1&limit=5"
const transactionIndexVersion = "YNX-NETWORK-RPC-INDEX-SAMPLE/v1"

type transactionIndexSample struct {
	Version        string               `json:"version"`
	Classification string               `json:"classification"`
	Authority      bool                 `json:"authority"`
	Endpoint       string               `json:"endpoint"`
	ObservedAt     string               `json:"observedAt"`
	BodySHA256     string               `json:"bodySHA256"`
	HeadHeight     string               `json:"headHeight"`
	Returned       string               `json:"returned"`
	Limit          string               `json:"limit"`
	Transactions   []sampledTransaction `json:"transactions"`
}

// Only use the separate index when all requested block transaction lists were
// explicitly absent. A complete empty sample, invalid block, partial sample,
// or existing transaction must not cause an implicit extra RPC read.
func shouldReadTransactionIndex(report readonlyReport) bool {
	if report.Status != "reported" {
		return false
	}
	var sample transactionSample
	if json.Unmarshal(report.Data, &sample) != nil || sample.Version != transactionSampleVersion ||
		sample.Classification != receipt.RPCOnly || sample.Authority || sample.Code != "NOT_SUPPLIED" ||
		sample.ListsComplete || sample.RequestedBlocks == "0" || sample.AcceptedBlocks != sample.RequestedBlocks ||
		sample.Truncated || sample.ScannedTransactions != "0" || sample.ValidTransactions != "0" || sample.InvalidTransactions != "0" || sample.DuplicateTransactions != "0" ||
		sample.Returned != "0" || len(sample.Transactions) != 0 || strconv.Itoa(len(sample.Blocks)) != sample.RequestedBlocks {
		return false
	}
	for _, block := range sample.Blocks {
		if block.Code != "TRANSACTIONS_NOT_SUPPLIED" || block.ListsComplete || block.BlockHash == nil || block.Time == nil || block.BodySHA256 == nil {
			return false
		}
	}
	return true
}

// This is a bounded projection of the fixed RPC index endpoint, not a proof,
// a claim that the index is current, or a block-window/TPS input. Keep only
// exact transaction identities and provenance; never round or display amounts.
func transactionIndexReport(rpc string, head uint64, index readonlyReport) readonlyReport {
	out := readonlyReport{Status: "unavailable", Code: "INVALID_INDEX_REPORT", Source: rpc, ObservedAt: index.ObservedAt, LatencyMicros: index.LatencyMicros}
	if index.Status != "reported" {
		if index.Code != "" {
			out.Code = index.Code
		}
		out.UpstreamHTTPStatus = index.UpstreamHTTPStatus
		return out
	}
	if head == 0 {
		out.Code = "STATUS_HEIGHT_NOT_SUPPLIED"
		return out
	}
	if index.Source != rpc+transactionIndexPath || !validReadonlyRPCJSON(index.Data) {
		return out
	}
	observed, err := time.Parse(time.RFC3339Nano, index.ObservedAt)
	if err != nil || observed.IsZero() {
		return out
	}
	var envelope map[string]json.RawMessage
	if json.Unmarshal(index.Data, &envelope) != nil || envelope == nil {
		return out
	}
	raw, ok := envelope["transactions"]
	if !ok {
		return out
	}
	var rows []json.RawMessage
	if bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		// Accept null only for an explicitly empty gateway page or the known
		// indexer v1 empty-cursor envelope. A bare null remains ambiguous.
		if !emptyNullTransactionIndex(envelope) {
			return out
		}
	} else if json.Unmarshal(raw, &rows) != nil || len(rows) > 5 {
		return out
	}
	// A gateway can return no mapped rows while separately reporting Whole
	// batches or unsupported transactions. That is not an empty index result.
	if len(rows) == 0 {
		other, valid := otherTransactionRows(envelope)
		if !valid {
			return out
		}
		if other {
			out.Code = "INDEX_OTHER_TRANSACTIONS"
			return out
		}
	}
	sum := sha256.Sum256(index.Data)
	sample := transactionIndexSample{Version: transactionIndexVersion, Classification: receipt.RPCOnly, Endpoint: index.Source, ObservedAt: index.ObservedAt, BodySHA256: hex.EncodeToString(sum[:]), HeadHeight: strconv.FormatUint(head, 10), Limit: "5", Transactions: []sampledTransaction{}}
	seen := make(map[string]bool, len(rows))
	for _, row := range rows {
		var fields map[string]json.RawMessage
		if json.Unmarshal(row, &fields) != nil || fields == nil {
			return out
		}
		hash, hashOK := sampleHash(fields["hash"])
		blockHash, blockOK := sampleHash(fields["blockHash"])
		height, heightOK := sampleUint(fields["blockNumber"])
		at, timeOK := sampleTime(fields["timestamp"])
		key := strings.ToLower(strings.TrimPrefix(hash, "0x"))
		if !hashOK || !blockOK || !heightOK || height == 0 || height > head || !timeOK || seen[key] {
			return out
		}
		seen[key] = true
		sample.Transactions = append(sample.Transactions, sampledTransaction{Hash: hash, Height: strconv.FormatUint(height, 10), BlockHash: blockHash, Time: at, Source: index.Source, ObservedAt: index.ObservedAt})
	}
	// The indexer orders by timestamp, which need not be monotonic in height.
	// Sort the bounded observations for the UI's highest-reported-height
	// label; equal-height rows retain their original source order.
	sort.SliceStable(sample.Transactions, func(i, j int) bool {
		left, _ := strconv.ParseUint(sample.Transactions[i].Height, 10, 64)
		right, _ := strconv.ParseUint(sample.Transactions[j].Height, 10, 64)
		return left > right
	})
	sample.Returned = strconv.Itoa(len(sample.Transactions))
	payload, err := json.Marshal(sample)
	if err != nil {
		return out
	}
	out.Status, out.Code, out.Data = "reported", "", payload
	return out
}

func emptyNullTransactionIndex(envelope map[string]json.RawMessage) bool {
	// The indexer uses append(nil, page...), which encodes an empty first
	// page as null. Its v1 response has exactly these three fields and an
	// empty continuation cursor; no network-wide emptiness is inferred.
	if len(envelope) == 3 && bytes.Equal(bytes.TrimSpace(envelope["cursorVersion"]), []byte("1")) && bytes.Equal(bytes.TrimSpace(envelope["nextCursor"]), []byte(`""`)) {
		return true
	}
	for key, expected := range map[string]string{"page": "1", "limit": "5", "total": "0", "nextPage": "null"} {
		if !bytes.Equal(bytes.TrimSpace(envelope[key]), []byte(expected)) {
			return false
		}
	}
	other, valid := otherTransactionRows(envelope)
	return valid && !other
}

func otherTransactionRows(envelope map[string]json.RawMessage) (bool, bool) {
	other := false
	for _, key := range []string{"unmappedTransactions", "pqBatches", "transactionOrder", "importedTransactionOrder"} {
		if raw, ok := envelope[key]; ok {
			var entries []json.RawMessage
			if json.Unmarshal(raw, &entries) != nil {
				return false, false
			}
			other = other || len(entries) != 0
		}
	}
	return other, true
}
