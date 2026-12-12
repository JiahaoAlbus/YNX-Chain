package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strconv"
	"strings"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/receipt"
)

const transactionSampleVersion = "YNX-NETWORK-RPC-TRANSACTION-SAMPLE/v1"
const transactionSampleLimit = 20

type sampledTransaction struct {
	Hash       string `json:"hash"`
	Height     string `json:"height"`
	BlockHash  string `json:"blockHash"`
	Time       string `json:"time"`
	Source     string `json:"source"`
	ObservedAt string `json:"observedAt"`
}
type transactionSampleBlock struct {
	Height               string  `json:"height"`
	Code                 string  `json:"code"`
	Source               string  `json:"source"`
	ObservedAt           string  `json:"observedAt"`
	BodySHA256           *string `json:"bodySHA256"`
	BlockHash            *string `json:"blockHash"`
	Time                 *string `json:"time"`
	Format               *string `json:"format"`
	ReportedTransactions *string `json:"reportedTransactions"`
	ListsComplete        bool    `json:"listsComplete"`
}
type transactionSample struct {
	Version               string                   `json:"version"`
	Classification        string                   `json:"classification"`
	Authority             bool                     `json:"authority"`
	Code                  string                   `json:"code"`
	HeadHeight            string                   `json:"headHeight"`
	FromHeight            string                   `json:"fromHeight"`
	ToHeight              string                   `json:"toHeight"`
	RequestedBlocks       string                   `json:"requestedBlocks"`
	AcceptedBlocks        string                   `json:"acceptedBlocks"`
	ScannedTransactions   string                   `json:"scannedTransactions"`
	ValidTransactions     string                   `json:"validTransactions"`
	InvalidTransactions   string                   `json:"invalidTransactions"`
	DuplicateTransactions string                   `json:"duplicateTransactions"`
	MaxTransactions       string                   `json:"maxTransactions"`
	Returned              string                   `json:"returned"`
	ListsComplete         bool                     `json:"listsComplete"`
	Truncated             bool                     `json:"truncated"`
	Transactions          []sampledTransaction     `json:"transactions"`
	Blocks                []transactionSampleBlock `json:"blocks"`
}

func sampleUint(raw json.RawMessage) (uint64, bool) {
	s := string(bytes.TrimSpace(raw))
	if strings.HasPrefix(s, `"`) {
		if json.Unmarshal(raw, &s) != nil {
			return 0, false
		}
	}
	n, err := strconv.ParseUint(s, 10, 64)
	return n, err == nil && strconv.FormatUint(n, 10) == s
}
func sampleString(raw json.RawMessage) (string, bool) {
	var s string
	if err := json.Unmarshal(raw, &s); err != nil || s == "" {
		return "", false
	}
	return s, true
}
func sampleHash(raw json.RawMessage) (string, bool) {
	s, ok := sampleString(raw)
	return s, ok && txPattern.MatchString(s)
}
func sampleTime(raw json.RawMessage) (string, bool) {
	s, ok := sampleString(raw)
	if !ok || len(s) > 40 {
		return "", false
	}
	t, err := time.Parse(time.RFC3339Nano, s)
	return s, err == nil && !t.IsZero()
}
func sameSampleHash(a, b string) bool {
	return strings.EqualFold(strings.TrimPrefix(a, "0x"), strings.TrimPrefix(b, "0x"))
}

// This samples only the already fetched fixed four-block window. No URL,
// transaction detail, indexer, member lookup, network discovery or additional
// RPC is selected. Body hashes and matching fields are provenance DATA, never
// inclusion/finality, a Source, an account result or a verification receipt.
func transactionSampleReport(rpc string, height uint64, headHash string, window readonlyReport) readonlyReport {
	observed := time.Now().UTC().Format(time.RFC3339Nano)
	out := readonlyReport{Status: "unavailable", Code: "INVALID_BLOCK_WINDOW", Source: rpc, ObservedAt: observed}
	var rawWindow struct {
		Version    string           `json:"version"`
		HeadHeight string           `json:"headHeight"`
		Blocks     []readonlyReport `json:"blocks"`
	}
	count := 4
	if height < uint64(count) {
		count = int(height)
	}
	if count == 0 || window.Status != "reported" || window.Source != rpc || json.Unmarshal(window.Data, &rawWindow) != nil || rawWindow.Version != "YNX-NETWORK-RPC-BLOCK-WINDOW/v1" || rawWindow.HeadHeight != strconv.FormatUint(height, 10) || len(rawWindow.Blocks) != count {
		return out
	}
	s := transactionSample{Version: transactionSampleVersion, Classification: receipt.RPCOnly, Code: "PARTIAL", HeadHeight: strconv.FormatUint(height, 10), FromHeight: strconv.FormatUint(height-uint64(count)+1, 10), ToHeight: strconv.FormatUint(height, 10), RequestedBlocks: strconv.Itoa(count), MaxTransactions: strconv.Itoa(transactionSampleLimit), Transactions: []sampledTransaction{}, Blocks: []transactionSampleBlock{}, ListsComplete: true}
	seen := map[string]bool{}
	var accepted, scanned, valid, invalid, duplicates, missing uint64
	invalidReport := false
	for i, report := range rawWindow.Blocks {
		requested := height - uint64(i)
		b := transactionSampleBlock{Height: strconv.FormatUint(requested, 10), Code: "RPC_UNAVAILABLE", Source: rpc + "/blocks/" + strconv.FormatUint(requested, 10), ObservedAt: report.ObservedAt}
		finish := func() {
			s.ListsComplete = s.ListsComplete && b.ListsComplete
			s.Blocks = append(s.Blocks, b)
		}
		if report.Status != "reported" {
			if report.Code != "" {
				b.Code = report.Code
			}
			finish()
			continue
		}
		if report.Source != b.Source {
			b.Code = "INVALID_COLLECTION_METADATA"
			invalidReport = true
			finish()
			continue
		}
		if t, err := time.Parse(time.RFC3339Nano, report.ObservedAt); err != nil || t.IsZero() {
			b.Code = "INVALID_COLLECTION_METADATA"
			invalidReport = true
			finish()
			continue
		}
		hash := sha256.Sum256(report.Data)
		bodyHash := hex.EncodeToString(hash[:])
		b.BodySHA256 = &bodyHash
		var fields map[string]json.RawMessage
		if !validReadonlyRPCJSON(report.Data) || json.Unmarshal(report.Data, &fields) != nil || fields == nil {
			b.Code = "INVALID_BLOCK_REPORT"
			invalidReport = true
			finish()
			continue
		}
		h, hOK := sampleUint(fields["height"])
		blockHash, hashOK := sampleHash(fields["hash"])
		blockTime, timeOK := sampleTime(fields["time"])
		if !hOK || h != requested || !hashOK || !timeOK || i == 0 && headHash != "" && (!txPattern.MatchString(headHash) || !sameSampleHash(headHash, blockHash)) {
			b.Code = "INVALID_BLOCK_REPORT"
			if hOK && h != requested {
				b.Code = "BLOCK_HEIGHT_MISMATCH"
			} else if hashOK && i == 0 && headHash != "" && !sameSampleHash(headHash, blockHash) {
				b.Code = "BLOCK_HASH_MISMATCH"
			}
			invalidReport = true
			finish()
			continue
		}
		accepted++
		b.BlockHash, b.Time = &blockHash, &blockTime
		list, native := fields["transactionOrder"]
		format := "transactionOrder"
		if !native {
			format = "transactions"
			list = fields[format]
		}
		b.Format = &format
		if !native && (len(list) == 0 || bytes.Equal(bytes.TrimSpace(list), []byte("null"))) {
			b.Code = "TRANSACTIONS_NOT_SUPPLIED"
			missing++
			finish()
			continue
		}
		var entries []json.RawMessage
		if len(list) == 0 || bytes.Equal(bytes.TrimSpace(list), []byte("null")) || json.Unmarshal(list, &entries) != nil || entries == nil {
			b.Code = "INVALID_TRANSACTION_LIST"
			invalidReport = true
			finish()
			continue
		}
		n := strconv.Itoa(len(entries))
		b.ReportedTransactions = &n
		scanned += uint64(len(entries))
		b.Code, b.ListsComplete = "REPORTED", true
		if len(entries) == 0 {
			b.Code = "EMPTY"
		}
		if rawCount, present := fields["cometTransactionCount"]; native || present {
			count, ok := sampleUint(rawCount)
			if !ok || count != uint64(len(entries)) {
				b.Code, b.ListsComplete = "TRANSACTION_COUNT_MISMATCH", false
				invalidReport = true
			}
		}
		for index := len(entries) - 1; index >= 0; index-- {
			entry := entries[index]
			id, ok := sampleHash(entry) // Existing legacy string-hash lists.
			var tx map[string]json.RawMessage
			if native || !ok {
				if json.Unmarshal(entry, &tx) != nil || tx == nil {
					ok = false
				} else {
					id, ok = sampleHash(tx["hash"])
				}
			}
			if ok && native {
				at, goodIndex := sampleUint(tx["cometIndex"])
				atHeight, goodHeight := sampleUint(tx["height"])
				ok = goodIndex && at == uint64(index) && goodHeight && atHeight == requested
			}
			if ok && !native && tx != nil {
				if rawHeight, present := tx["blockNumber"]; present {
					atHeight, good := sampleUint(rawHeight)
					ok = good && atHeight == requested
				}
				if rawHash, present := tx["blockHash"]; present {
					atHash, good := sampleHash(rawHash)
					ok = ok && good && sameSampleHash(atHash, blockHash)
				}
			}
			if !ok {
				invalid++
				b.Code, b.ListsComplete = "INVALID_TRANSACTION_LIST", false
				invalidReport = true
				continue
			}
			key := strings.ToLower(strings.TrimPrefix(id, "0x"))
			if seen[key] {
				duplicates++
				b.Code, b.ListsComplete = "DUPLICATE_TRANSACTION_HASH", false
				invalidReport = true
				continue
			}
			seen[key] = true
			valid++
			if len(s.Transactions) < transactionSampleLimit {
				s.Transactions = append(s.Transactions, sampledTransaction{Hash: id, Height: b.Height, BlockHash: blockHash, Time: blockTime, Source: b.Source, ObservedAt: report.ObservedAt})
			}
		}
		finish()
	}
	s.AcceptedBlocks, s.ScannedTransactions, s.ValidTransactions, s.InvalidTransactions, s.DuplicateTransactions = strconv.FormatUint(accepted, 10), strconv.FormatUint(scanned, 10), strconv.FormatUint(valid, 10), strconv.FormatUint(invalid, 10), strconv.FormatUint(duplicates, 10)
	s.Returned, s.Truncated = strconv.Itoa(len(s.Transactions)), valid > transactionSampleLimit
	switch {
	case s.ListsComplete && valid == 0:
		s.Code = "EMPTY"
	case s.ListsComplete:
		s.Code = "REPORTED"
	case valid != 0:
		s.Code = "PARTIAL"
	case invalidReport:
		s.Code = "INVALID_REPORT"
	case missing == uint64(count):
		s.Code = "NOT_SUPPLIED"
	case accepted == 0:
		s.Code = "UNAVAILABLE"
	}
	out.Status, out.Code = "reported", ""
	out.Data, _ = json.Marshal(s)
	return out
}
