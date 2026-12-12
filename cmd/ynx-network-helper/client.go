package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"sync"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/receipt"
)

type readonlyReport struct {
	Status             string          `json:"status"`
	Data               json.RawMessage `json:"data,omitempty"`
	Code               string          `json:"code,omitempty"`
	UpstreamHTTPStatus int             `json:"upstreamHttpStatus,omitempty"`
	Source             string          `json:"source"`
	ObservedAt         string          `json:"observedAt,omitempty"`
	LatencyMicros      string          `json:"latencyMicros,omitempty"`
}

// Only fixed read-only routes can reach this transport. An upstream response
// supplies data, never local authority, peer identity, or a checkpoint.
func (h *helper) readReport(ctx context.Context, path string, limit int64) readonlyReport {
	return h.readRPCReport(ctx, path, limit, false)
}

func (h *helper) readRPCReport(ctx context.Context, path string, limit int64, proofCollector bool) (r readonlyReport) {
	began := time.Now()
	defer func() {
		r.ObservedAt = time.Now().UTC().Format(time.RFC3339Nano)
		r.LatencyMicros = strconv.FormatInt(time.Since(began).Microseconds(), 10)
	}()
	r = readonlyReport{Status: "unavailable", Source: h.rpc + path}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, r.Source, nil)
	if err != nil {
		r.Code = "RPC_UNAVAILABLE"
		return r
	}
	resp, err := h.client.Do(req)
	if err != nil {
		r.Code = "RPC_UNAVAILABLE"
		return r
	}
	defer resp.Body.Close()
	pending := proofCollector && resp.StatusCode == http.StatusAccepted
	if resp.StatusCode != http.StatusOK && !pending {
		r.UpstreamHTTPStatus = resp.StatusCode
		r.Code = "RPC_HTTP_ERROR"
		if proofCollector {
			r.Code = proofCollectorHTTPCode(resp.StatusCode)
		}
		return r
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if pending {
		r.Code = h.pendingProofCollectorCode(ctx, path, raw, err == nil && int64(len(raw)) <= limit)
		return r
	}
	if err != nil || int64(len(raw)) > limit {
		r.Code = "RPC_RESPONSE_LIMIT"
		return r
	}
	if !validReadonlyRPCJSON(raw) {
		r.Code = "RPC_INVALID_JSON"
		return r
	}
	r.Status = "reported"
	r.Data = raw
	return r
}
func (h *helper) nodeReport(w http.ResponseWriter, r *http.Request) {
	var empty struct{}
	if !decode(w, r, &empty) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 18*time.Second)
	defer cancel()
	// A slow validator response must not consume the block read's entire
	// remaining deadline. Start blocks as soon as status supplies its height.
	validators := make(chan readonlyReport, 1)
	go func() { validators <- h.readReport(ctx, "/validators", 1<<20) }()
	statusReport := h.readReport(ctx, "/status", 1<<20)
	latest := readonlyReport{Status: "unavailable", Code: "STATUS_HEIGHT_NOT_SUPPLIED", Source: h.rpc}
	window := readonlyReport{Status: "unavailable", Code: "STATUS_HEIGHT_NOT_SUPPLIED", Source: h.rpc}
	transactions := readonlyReport{Status: "unavailable", Code: "STATUS_HEIGHT_NOT_SUPPLIED", Source: h.rpc}
	var status struct {
		Height          uint64 `json:"height"`
		LatestBlockHash string `json:"latestBlockHash"`
	}
	if statusReport.Status == "reported" && json.Unmarshal(statusReport.Data, &status) == nil && status.Height > 0 {
		latest, window = h.readBlockWindow(ctx, status.Height)
		transactions = transactionSampleReport(h.rpc, status.Height, status.LatestBlockHash, window)
	}
	indexReport := readonlyReport{Status: "unavailable", Code: "INDEX_NOT_REQUESTED", Source: h.rpc}
	if shouldReadTransactionIndex(transactions) {
		// An auxiliary index must not consume the whole snapshot deadline and
		// delay the already retrieved head and block reports indefinitely.
		indexCtx, cancelIndex := context.WithTimeout(ctx, 4*time.Second)
		indexRead := h.readReport(indexCtx, transactionIndexPath, 1<<20)
		if indexRead.Status != "reported" && indexCtx.Err() == context.DeadlineExceeded && ctx.Err() == nil {
			indexRead.Code = "INDEX_TIMEOUT"
		}
		indexReport = transactionIndexReport(h.rpc, status.Height, indexRead)
		cancelIndex()
	}
	validatorReport := <-validators
	h.sendAuthorizedJSON(w, r, map[string]any{"classification": receipt.RPCOnly, "source": h.rpc, "receivedAt": time.Now().UTC().Format(time.RFC3339Nano), "reports": map[string]readonlyReport{"status": statusReport, "latestBlock": latest, "recentBlocks": window, "recentTransactions": transactions, "transactionIndex": indexReport, "validators": validatorReport}})
}

// A fixed four-block window bounds traffic and memory. This collection is
// RPC data only; no reported hash or parent link becomes an independent proof.
func (h *helper) readBlockWindow(ctx context.Context, height uint64) (readonlyReport, readonlyReport) {
	if height == 0 {
		r := readonlyReport{Status: "unavailable", Code: "STATUS_HEIGHT_NOT_SUPPLIED", Source: h.rpc}
		return r, r
	}
	count := 4
	if height < uint64(count) {
		count = int(height)
	}
	blocks := make([]readonlyReport, count)
	jobs := make(chan int, count)
	for i := 0; i < count; i++ {
		jobs <- i
	}
	close(jobs)
	var wg sync.WaitGroup
	for n := 0; n < 3 && n < count; n++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range jobs {
				blocks[i] = h.readReport(ctx, "/blocks/"+strconv.FormatUint(height-uint64(i), 10), 512<<10)
			}
		}()
	}
	wg.Wait()
	raw, _ := json.Marshal(struct {
		Version    string           `json:"version"`
		HeadHeight string           `json:"headHeight"`
		Blocks     []readonlyReport `json:"blocks"`
	}{"YNX-NETWORK-RPC-BLOCK-WINDOW/v1", strconv.FormatUint(height, 10), blocks})
	return blocks[0], readonlyReport{Status: "reported", Source: h.rpc, ObservedAt: time.Now().UTC().Format(time.RFC3339Nano), Data: raw}
}
func (h *helper) clientReceipt(w http.ResponseWriter, r *http.Request) {
	var in struct {
		TxID string `json:"txId"`
	}
	if !decode(w, r, &in) {
		return
	}
	if !txPattern.MatchString(in.TxID) {
		denied(w, 400, "INVALID_TX_ID")
		return
	}
	if h.receipts == nil {
		denied(w, 503, "RECEIPTS_NOT_CONFIGURED")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 18*time.Second)
	defer cancel()
	var report readonlyReport
	var pending sync.WaitGroup
	pending.Add(1)
	go func() { defer pending.Done(); report = h.readReport(ctx, "/txs/"+url.PathEscape(in.TxID), 2<<20) }()
	collection := readonlyReport{Status: "unavailable", Code: "PROOF_NOT_SUPPLIED"}
	path, err := h.pqCommand.CollectorPath(in.TxID)
	if err != nil {
		collection.Code = "TARGET_NOT_CONFIGURED"
	} else {
		collection = h.readRPCReport(ctx, path, 4<<20, true)
	}
	pending.Wait()
	view := rpcOnlyProofCollection(in.TxID, collection.Source, collection.Code)
	if collection.Status == "reported" {
		view = h.pqCommand.Verify(ctx, in.TxID, collection.Data)
	}
	// Keep source collection status separate from the original verifier result.
	// Raw source proof is not a fresh trust source on historical readback.
	collection.Data = nil
	v, _ := json.Marshal(view)
	proof, _ := json.Marshal(collection)
	rawReport := report.Data
	report.Data = nil
	reportMetadata, _ := json.Marshal(report)
	h.sendAuthorizedJSON(w, r, receipt.ClientReceipt{TxID: in.TxID, ContextPin: h.historyContextPin, View: v, Report: rawReport, ReportText: string(rawReport), ReportCollection: reportMetadata, ReportedBy: report.Source, ProofCollection: proof})
}
func (h *helper) listReceipts(w http.ResponseWriter, r *http.Request) {
	var empty struct{}
	if !decode(w, r, &empty) {
		return
	}
	if h.receipts == nil {
		denied(w, 503, "RECEIPTS_NOT_CONFIGURED")
		return
	}
	receipts, err := h.receipts.ReadList(r.Context())
	if err != nil {
		denied(w, 503, "RECEIPTS_UNAVAILABLE")
		return
	}
	h.sendAuthorizedJSON(w, r, map[string]any{"classification": "historical-local-projection", "authority": false, "receipts": receipts})
}
func (h *helper) getReceipt(w http.ResponseWriter, r *http.Request) {
	var in struct {
		ID string `json:"id"`
	}
	if !decode(w, r, &in) {
		return
	}
	if len(in.ID) != 64 || !txPattern.MatchString(in.ID) {
		denied(w, 400, "INVALID_RECEIPT_ID")
		return
	}
	if h.receipts == nil {
		denied(w, 503, "RECEIPTS_NOT_CONFIGURED")
		return
	}
	record, ok, err := h.receipts.ReadReceipt(r.Context(), in.ID)
	if err != nil {
		denied(w, 503, "RECEIPTS_UNAVAILABLE")
		return
	}
	if !ok {
		denied(w, 404, "RECEIPT_NOT_FOUND")
		return
	}
	h.sendAuthorizedJSON(w, r, map[string]any{"historical": true, "authority": false, "receipt": record})
}
func (h *helper) nativeStatus(w http.ResponseWriter, r *http.Request) {
	var empty struct{}
	if !decode(w, r, &empty) {
		return
	}
	result := map[string]any{"native": nil, "browserIdentityVerified": false, "note": "Kernel credentials authenticate the helper's native self-connection; browser identity and management approval are not established."}
	if h.ipcDirectory == "" {
		result["code"] = "NATIVE_UNAVAILABLE"
	} else {
		ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
		defer cancel()
		response, err := localipc.Call(ctx, h.ipcDirectory, localipc.Request{Version: localipc.Version, ID: randomToken(), Operation: "status"})
		if err != nil {
			result["code"] = "NATIVE_UNAVAILABLE"
		} else {
			result["native"] = response
		}
	}
	h.sendAuthorizedJSON(w, r, result)
}
