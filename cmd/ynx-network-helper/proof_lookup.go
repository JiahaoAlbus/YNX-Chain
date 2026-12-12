package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/receipt"
)

func proofCollectorHTTPCode(status int) string {
	if status == http.StatusNotFound {
		return "PROOF_NOT_SUPPLIED"
	}
	return "RPC_HTTP_ERROR"
}

func (h *helper) pendingProofCollectorCode(ctx context.Context, path string, raw []byte, complete bool) string {
	// path comes only from the original CollectorPath selector. Its ABCI
	// hash can be distinct from the user-facing native/member transaction.
	prefix, ok := strings.CutPrefix(path, "/txs/")
	hash, _, separator := strings.Cut(prefix, "/")
	if complete && ok && separator && h.pqCommand.MatchesPendingPQCollector(ctx, raw, hash) {
		return "PROOF_PENDING"
	}
	return "INVALID_PROOF_SOURCE_RESPONSE"
}

func rpcOnlyProofCollection(txID, source, code string) receipt.PQProofView {
	var detail string
	switch code {
	case "PROOF_PENDING":
		detail = "证明来源报告尚未提供后继区块的原始证明；当前仅显示 RPC 报告。"
	case "PROOF_NOT_SUPPLIED":
		detail = "证明来源未返回这笔交易的原始证明。"
	case "TARGET_NOT_CONFIGURED":
		detail = "这笔交易不在当前独立核验上下文所指定的范围内。"
	case "RPC_HTTP_ERROR":
		detail = "证明来源返回 HTTP 错误；本次无法取得原始证明。"
	case "RPC_UNAVAILABLE":
		detail = "无法连接到证明来源；本次没有取回原始证明。"
	case "RPC_RESPONSE_LIMIT":
		detail = "证明来源响应超出读取限制或未完整返回。"
	case "RPC_INVALID_JSON", "INVALID_PROOF_SOURCE_RESPONSE":
		detail = "证明来源响应不符合原始证明传输格式。"
	default:
		code = "NOT_SUPPLIED"
		detail = "原生证明与独立固定的原 CORE 信任材料尚未共同提供。"
	}
	return receipt.PQProofView{ProofView: receipt.ProofView{Level: receipt.RPCOnly, TxID: txID, Source: source, Reason: code, Detail: detail}, StateScope: "transaction-result-only"}
}

// Error publication follows the same live pairing fence as proof views.
func (h *helper) sendProofSourceError(w http.ResponseWriter, r *http.Request, code string, upstreamStatus int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if r.Context().Err() != nil || h.ticket == "" || !h.now().Before(h.ticketUntil) || h.ticketContext.Err() != nil {
		denied(w, http.StatusUnauthorized, "PAIRING_REQUIRED")
		return
	}
	sendJSON(w, http.StatusBadGateway, map[string]any{"error": code, "upstreamStatus": upstreamStatus})
}

// This reads only the original collector route at the fixed local configuration
// source. A successful collection remains RPC_ONLY until original CORE verifies
// it using the independently pinned local invocation context.
func (h *helper) lookupProof(w http.ResponseWriter, r *http.Request) {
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
	path, err := h.pqCommand.CollectorPath(in.TxID)
	if err != nil {
		denied(w, 400, "TARGET_NOT_CONFIGURED")
		return
	}
	endpoint := h.rpc + path
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, endpoint, nil)
	if err != nil {
		denied(w, 502, "RPC_UNAVAILABLE")
		return
	}
	resp, err := h.client.Do(req)
	if err != nil {
		if r.Context().Err() != nil {
			denied(w, 401, "PAIRING_REQUIRED")
		} else {
			denied(w, 502, "PROOF_SOURCE_UNAVAILABLE")
		}
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusAccepted {
		h.sendProofSourceError(w, r, proofCollectorHTTPCode(resp.StatusCode), resp.StatusCode)
		return
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, (4<<20)+1))
	if r.Context().Err() != nil {
		denied(w, 401, "PAIRING_REQUIRED")
		return
	}
	if resp.StatusCode == http.StatusAccepted {
		if h.pendingProofCollectorCode(r.Context(), path, raw, err == nil && len(raw) <= 4<<20) == "PROOF_PENDING" {
			view := rpcOnlyProofCollection(in.TxID, endpoint, "PROOF_PENDING")
			h.sendAuthorizedJSON(w, r, map[string]any{"view": view, "reportedBy": endpoint})
			return
		}
		h.sendProofSourceError(w, r, "INVALID_PROOF_SOURCE_RESPONSE", resp.StatusCode)
		return
	}
	if err != nil || len(raw) > 4<<20 || !json.Valid(raw) {
		denied(w, 502, "INVALID_PROOF_SOURCE_RESPONSE")
		return
	}
	view := h.pqCommand.Verify(r.Context(), in.TxID, raw)
	h.sendAuthorizedJSON(w, r, map[string]any{"view": view, "reportedBy": endpoint})
}
