package bftgateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"reflect"
	"strconv"
	"strings"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
)

// One outer transaction and at most this many Whole members are examined per
// request. Empty results still have a continuation when unexamined rows remain.
const activityMemberWindow = 25
const activityMaxResponse = 512 << 10

type accountActivityPage struct {
	Version       string                            `json:"version"`
	Account       string                            `json:"account"`
	Observation   string                            `json:"observation"`
	Completeness  string                            `json:"completeness"`
	Migration     *consensus.MigrationHistoryAnchor `json:"migration"`
	UpperHeight   int64                             `json:"upperHeight,string"`
	UpperHash     string                            `json:"upperHash"`
	UpperHashKind string                            `json:"upperHashKind"`
	Transactions  []chain.Transaction               `json:"transactions"`
	PQMembers     []accountActivityMember           `json:"pqMembers"`
	Unresolved    []accountActivityUnresolved       `json:"unresolved"`
	NextPageURL   string                            `json:"nextPageURL,omitempty"`
}

type accountActivityUnresolved struct {
	OuterHash   string  `json:"outerHash"`
	Height      uint64  `json:"height,string"`
	Index       uint32  `json:"index"`
	MemberIndex *uint32 `json:"memberIndex,omitempty"`
	Reason      string  `json:"reason"`
}

// These fields are an explicit projection of the authenticated Whole result,
// not a manufactured chain.Transaction or a separate inclusion proof.
type accountActivityMember struct {
	OuterHash   string `json:"outerHash"`
	BatchHash   string `json:"batchHash"`
	MemberIndex uint32 `json:"memberIndex"`
	Outcome     string `json:"outcome"`
	Hash        string `json:"hash,omitempty"`
	From        string `json:"from"`
	To          string `json:"to"`
	Amount      uint64 `json:"amount,string"`
	Fee         uint64 `json:"fee,string"`
	Nonce       uint64 `json:"nonce,string"`
}

type activityPosition struct {
	namespace string
	height    uint64
	index     uint32
	hash      string
}

func activityRowPosition(page TransactionList) (activityPosition, bool, error) {
	if len(page.TransactionOrder)+len(page.ImportedTransactionOrder) > 1 {
		return activityPosition{}, false, errors.New("activity outer scan exceeded one row")
	}
	if len(page.TransactionOrder) == 1 {
		r := page.TransactionOrder[0]
		return activityPosition{"comet", r.Height, r.CometIndex, r.Hash}, true, nil
	}
	if len(page.ImportedTransactionOrder) == 1 {
		r := page.ImportedTransactionOrder[0]
		return activityPosition{"source", r.Height, r.NativeIndex, r.Hash}, true, nil
	}
	return activityPosition{}, false, nil
}
func (p activityPosition) token() string {
	return fmt.Sprintf("%s:%d:%d:%s", p.namespace, p.height, p.index, p.hash)
}
func activityFollows(prev, next activityPosition) bool {
	if prev.hash == next.hash {
		return false
	}
	if prev.namespace != next.namespace {
		return prev.namespace == "comet" && next.namespace == "source" && prev.index == 0
	}
	return next.height < prev.height && prev.index == 0 || next.height == prev.height && prev.index > 0 && next.index == prev.index-1
}

// This hash is a same-configured-RPC continuity observation, not a validated
// block/header proof or a claim that a legacy Devnet hash commits transaction
// contents. Source-import identity is separately bound by SourceAnchor.
func (g *Gateway) activityUpperHash(ctx context.Context, upper int64, anchor *consensus.MigrationHistoryAnchor) (string, error) {
	if upper == int64(anchor.MigrationHeight) {
		return anchor.MigrationBlockHash, nil
	}
	var b cometBlock
	var raw json.RawMessage
	if err := g.client.getBounded(ctx, "/block", url.Values{"height": {strconv.FormatInt(upper, 10)}}, &raw, cometBlockReadBytes); err != nil {
		return "", err
	}
	if err := identityUniqueJSON(raw); err != nil {
		return "", err
	}
	if err := json.Unmarshal(raw, &b); err != nil {
		return "", err
	}
	if b.Error != nil {
		return "", errors.New(cometError(b.Error))
	}
	h := strings.ToLower(b.Result.BlockID.Hash)
	if b.Result.Block.Header.Height != strconv.FormatInt(upper, 10) || !identityHash(h) {
		return "", errors.New("activity upper block identity unavailable")
	}
	return h, nil
}

func (g *Gateway) activityOriginalWhole(ctx context.Context, hash string) (PQWholeView, error) {
	var raw json.RawMessage
	if err := g.client.getBounded(ctx, "/tx", url.Values{"hash": {hash}, "prove": {"true"}}, &raw, 4<<20); err != nil {
		return PQWholeView{}, err
	}
	if err := identityUniqueJSON(raw); err != nil {
		return PQWholeView{}, err
	}
	var shape struct {
		Result *struct {
			Hash     *string          `json:"hash"`
			Height   *string          `json:"height"`
			Index    *uint32          `json:"index"`
			TxResult *json.RawMessage `json:"tx_result"`
			Tx       []byte           `json:"tx"`
		} `json:"result"`
		Error *cometRPCError `json:"error"`
	}
	if err := json.Unmarshal(raw, &shape); err != nil {
		return PQWholeView{}, err
	}
	if shape.Error != nil {
		return PQWholeView{}, errors.New(cometError(shape.Error))
	}
	if shape.Result == nil || shape.Result.Hash == nil || shape.Result.Height == nil || shape.Result.Index == nil || shape.Result.TxResult == nil || len(shape.Result.Tx) == 0 || !strings.EqualFold(*shape.Result.Hash, strings.TrimPrefix(hash, "0x")) {
		return PQWholeView{}, errors.New("original Whole index lacks exact required identity")
	}
	var indexed cometTxLookup
	if err := json.Unmarshal(raw, &indexed); err != nil {
		return PQWholeView{}, err
	}
	view, err := g.projectPQWhole(ctx, indexed.Result)
	if err == nil && view.ABCITransactionHash != hash {
		err = errors.New("original Whole lookup hash mismatch")
	}
	return view, err
}

func activityAddress(requested string) (string, error) {
	if strings.HasPrefix(requested, "ynx1") {
		address, err := accountaddress.Decode(requested)
		if err != nil {
			return "", err
		}
		canonical, err := accountaddress.Encode(address)
		if err != nil || canonical != requested {
			return "", errors.New("noncanonical account")
		}
		return address, nil
	}
	if !consensus.IsNativeAddress(requested) || strings.ToLower(requested) != requested {
		return "", errors.New("noncanonical account")
	}
	return requested, nil
}

// Unlike the legacy /txs projector this reader retains unsupported outer
// records as explicit UNKNOWN, so it can continue without inventing effects.
func (g *Gateway) projectActivityRows(ctx context.Context, rows []cometTx) (TransactionList, error) {
	if len(rows) == 0 {
		return g.projectTransactionRows(ctx, rows)
	}
	if len(rows) != 1 {
		return TransactionList{}, errors.New("activity outer scan exceeded its bound")
	}
	row := rows[0]
	kind, err := consensus.TransactionEnvelopeType(row.Tx)
	switch kind {
	case consensus.PQTransferType, consensus.PQMigrationType, consensus.PQRevocationType, consensus.PQInitialRegistrationType:
		if err == nil && row.TxResult.Code == 0 {
			view, e := g.projectPQMember(ctx, row)
			if e != nil || !view.Committed || view.Transaction == nil {
				return TransactionList{}, errors.New("original PQ member observation unavailable")
			}
			ref := CometTransactionReference{Hash: view.ABCITransactionHash, Type: kind, CometIndex: row.Index, Height: view.ExecutionHeight}
			return TransactionList{Transactions: []chain.Transaction{*view.Transaction}, TransactionOrder: []CometTransactionReference{ref}}, nil
		}
	case consensus.PQWholeType, consensus.PQEthereumValueType, consensus.SignedTransactionType, consensus.EthereumLegacyTransferType, consensus.EthereumAccessListTransferType, consensus.EthereumDynamicFeeTransferType:
		if err == nil && (row.TxResult.Code == 0 || kind == consensus.PQWholeType) {
			return g.projectTransactionRows(ctx, rows)
		}
	}
	h, e := strconv.ParseUint(row.Height, 10, 64)
	if e != nil {
		return TransactionList{}, e
	}
	ref := CometTransactionReference{Hash: consensus.SignedTransactionHash(row.Tx), Type: "unknown", CometIndex: row.Index, Height: h, UnsupportedProjection: "unsupported-or-rejected-outer"}
	return TransactionList{Transactions: []chain.Transaction{}, UnmappedTransactions: []CometTransactionReference{ref}, TransactionOrder: []CometTransactionReference{ref}}, nil
}

func (g *Gateway) handleAccountActivity(w http.ResponseWriter, r *http.Request) {
	// Limit in-process work for this route. Keep the slot until the entire
	// synchronous handler returns, even if its client has already cancelled.
	// A remote Comet server may continue after its HTTP connection closes; this
	// gate does not claim to limit or observe that remote process.
	w.Header().Set("Cache-Control", "no-store")
	select {
	case g.activitySlot <- struct{}{}:
		defer func() { <-g.activitySlot }()
	default:
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "unknown", "blocked": "busy"})
		return
	}
	boundHTTP := *g.client.httpClient
	boundHTTP.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	boundClient := *g.client
	boundClient.httpClient = &boundHTTP
	boundGateway := *g
	boundGateway.client = &boundClient
	boundGateway.handleAccountActivityBound(w, r)
}

func (g *Gateway) handleAccountActivityBound(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	account, err := activityAddress(r.PathValue("address"))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "canonical account required"})
		return
	}
	if g.migrationHeight == 0 {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "account history snapshot not supplied"})
		return
	}
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid activity continuation"})
		return
	}
	for key, values := range q {
		if len(values) != 1 || (key != "page" && key != "upper" && key != "source" && key != "head" && key != "member" && key != "outer" && key != "account" && key != "previous" && key != "total" && key != "view") {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid activity continuation"})
			return
		}
	}
	exact := q.Has("view")
	if exact && q.Get("view") != "exact-v2" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unsupported activity view"})
		return
	}
	page := 1
	if q.Has("page") {
		n, e := strconv.Atoi(q.Get("page"))
		if e != nil || n < 1 || strconv.Itoa(n) != q.Get("page") {
			writeJSON(w, 400, map[string]string{"error": "invalid page"})
			return
		}
		page = n
	}
	upper := int64(0)
	if q.Has("upper") {
		upper, err = strconv.ParseInt(q.Get("upper"), 10, 64)
		if err != nil || upper <= 0 || uint64(upper) < g.migrationHeight || strconv.FormatInt(upper, 10) != q.Get("upper") {
			writeJSON(w, 400, map[string]string{"error": "invalid upper height"})
			return
		}
	}
	member := 0
	if q.Has("member") {
		member, err = strconv.Atoi(q.Get("member"))
		if err != nil || member <= 0 || strconv.Itoa(member) != q.Get("member") || !q.Has("outer") {
			writeJSON(w, 400, map[string]string{"error": "invalid member continuation"})
			return
		}
	} else if q.Has("outer") {
		writeJSON(w, 400, map[string]string{"error": "unexpected outer identity"})
		return
	}
	if page > 1 || member > 0 {
		if upper == 0 || !identityHash(q.Get("head")) || !identityHash(q.Get("source")) || q.Get("account") != account || q.Get("previous") == "" || !q.Has("total") {
			writeJSON(w, 400, map[string]string{"error": "snapshot pins required"})
			return
		}
	} else if upper != 0 || q.Has("head") || q.Has("source") || q.Has("account") || q.Has("previous") || q.Has("total") {
		writeJSON(w, 400, map[string]string{"error": "unexpected first-page pins"})
		return
	}
	var initial consensus.MigrationHistoryPageView
	height, err := g.queryMigrationHistory(r.Context(), consensus.MigrationHistoryPagePath+"0/0", &initial)
	if err != nil || g.validateMigrationHistory(r.Context(), initial.MigrationHistoryAnchor, height) != nil || initial.Offset != 0 || initial.Limit != 0 || initial.Records == nil || len(initial.Records) != 0 || !identityHash(initial.SourceAnchor) {
		writeJSON(w, 502, map[string]string{"error": "source snapshot identity unavailable"})
		return
	}
	anchor := &initial.MigrationHistoryAnchor
	if upper == 0 {
		upper = height
	}
	if upper > height || uint64(upper) < anchor.MigrationHeight {
		writeJSON(w, 409, map[string]string{"error": "snapshot height unavailable"})
		return
	}
	if q.Has("source") && q.Get("source") != anchor.SourceAnchor {
		writeJSON(w, 409, map[string]string{"error": "source snapshot changed"})
		return
	}
	head, err := g.activityUpperHash(r.Context(), upper, anchor)
	if err != nil {
		writeJSON(w, 502, map[string]string{"error": err.Error()})
		return
	}
	if q.Has("head") && q.Get("head") != head {
		writeJSON(w, 409, map[string]string{"error": "upper block observation changed"})
		return
	}
	history, err := g.transactionHistoryPageWithProjector(r.Context(), page, 1, upper, g.projectActivityRows, true)
	if err != nil {
		writeJSON(w, 502, map[string]string{"status": "unknown", "blocked": "current-page", "error": err.Error()})
		return
	}
	if history.ImportedHistory == nil || *history.ImportedHistory != *anchor || history.CometHistoryUpperHeight != upper {
		writeJSON(w, 409, map[string]string{"error": "source snapshot changed during activity read"})
		return
	}
	position, hasRow, e := activityRowPosition(history)
	if e != nil {
		writeJSON(w, 502, map[string]string{"error": e.Error()})
		return
	}
	if !hasRow && history.Total > 0 {
		writeJSON(w, 409, map[string]string{"error": "activity page exceeds snapshot"})
		return
	}
	if page > 1 || member > 0 {
		if q.Get("total") != strconv.FormatUint(history.Total, 10) || !hasRow {
			writeJSON(w, 409, map[string]string{"error": "activity window changed"})
			return
		}
		prior := history
		if member == 0 {
			prior, e = g.transactionHistoryPageWithProjector(r.Context(), page-1, 1, upper, g.projectActivityRows, true)
			if e != nil || prior.ImportedHistory == nil || *prior.ImportedHistory != *anchor || prior.CometHistoryUpperHeight != upper || prior.Total != history.Total {
				writeJSON(w, 409, map[string]string{"error": "previous activity observation unavailable"})
				return
			}
		}
		previous, exists, e := activityRowPosition(prior)
		if e != nil || !exists || activityViewToken(previous, exact) != q.Get("previous") || member == 0 && !activityFollows(previous, position) {
			writeJSON(w, 409, map[string]string{"error": "activity row continuity changed"})
			return
		}
	}
	headKind := "comet-rpc-block-id"
	if uint64(upper) == anchor.MigrationHeight {
		headKind = "source-import-migration-block-hash"
	}
	out := accountActivityPage{Version: "ynx-account-activity-observation-v1", Account: account, Observation: "configured-rpc-only", Completeness: "unknown", Migration: anchor, UpperHeight: upper, UpperHash: head, UpperHashKind: headKind, Transactions: []chain.Transaction{}, PQMembers: []accountActivityMember{}, Unresolved: []accountActivityUnresolved{}}
	unknown := func(reason string, memberIndex *uint32) {
		out.Unresolved = append(out.Unresolved, accountActivityUnresolved{OuterHash: position.hash, Height: position.height, Index: position.index, MemberIndex: memberIndex, Reason: reason})
	}
	add := func(tx chain.Transaction) {
		if tx.From == account || tx.To == account {
			out.Transactions = append(out.Transactions, tx)
		}
	}
	for _, tx := range history.Transactions {
		add(tx)
	}
	if member > 0 && len(history.PQBatches) != 1 {
		writeJSON(w, 409, map[string]string{"error": "member continuation lost its batch"})
		return
	}
	moreMember := 0
	outer := ""
	if len(history.PQBatches) == 1 {
		batch := history.PQBatches[0]
		outer = batch.ABCITransactionHash
		if member > 0 && q.Get("outer") != outer {
			writeJSON(w, 409, map[string]string{"error": "member continuation batch changed"})
			return
		}
		if !batch.Committed {
			if member > 0 {
				writeJSON(w, 409, map[string]string{"error": "original batch outcome changed"})
				return
			}
			unknown("pq-whole-rejected", nil)
		} else {
			view, e := g.activityOriginalWhole(r.Context(), outer)
			if e != nil || !view.Committed || view.ExecutionHeight != batch.ExecutionHeight || view.BatchHash != batch.BatchHash || view.CometIndex == nil || batch.CometIndex == nil || *view.CometIndex != *batch.CometIndex || !reflect.DeepEqual(view.Results, batch.Results) {
				writeJSON(w, 502, map[string]string{"error": "original batch observation changed"})
				return
			}
			whole, e := ynxbatch.DecodeWhole(view.Whole)
			if e != nil || len(whole.Messages) != len(view.Results) || member >= len(view.Results) {
				writeJSON(w, 409, map[string]string{"error": "invalid original member position"})
				return
			}
			end := member + activityMemberWindow
			if end < len(view.Results) {
				moreMember = end
			} else {
				end = len(view.Results)
			}
			for i := member; i < end; i++ {
				result := view.Results[i]
				transfer, e := ynxauth.DecodeTransfer(whole.Messages[i])
				if e != nil {
					if result.Outcome == "rejected" {
						idx := uint32(i)
						unknown("pq-rejected-member-identity", &idx)
						continue
					}
					writeJSON(w, 502, map[string]string{"error": "invalid authenticated member"})
					return
				}
				if transfer.From == account || transfer.To == account {
					out.PQMembers = append(out.PQMembers, accountActivityMember{OuterHash: outer, BatchHash: view.BatchHash, MemberIndex: uint32(i), Outcome: result.Outcome, Hash: result.TransactionHash, From: transfer.From, To: transfer.To, Amount: transfer.Amount, Fee: transfer.Fee, Nonce: transfer.Nonce})
				}
			}
		}
	}
	for _, ref := range history.UnmappedTransactions {
		unknown(ref.UnsupportedProjection, nil)
	}
	if len(history.PQBatches) == 0 && len(history.UnmappedTransactions) == 0 && len(history.Transactions) == 0 && history.Total > 0 {
		unknown("unmapped-transaction", nil)
	}
	if moreMember > 0 || history.NextPage != nil {
		if !hasRow {
			writeJSON(w, 502, map[string]string{"error": "continuation lacks original row"})
			return
		}
		next := page
		vals := url.Values{"page": {strconv.Itoa(page)}, "upper": {strconv.FormatInt(upper, 10)}, "source": {anchor.SourceAnchor}, "head": {head}, "account": {account}, "previous": {activityViewToken(position, exact)}, "total": {strconv.FormatUint(history.Total, 10)}}
		if exact {
			vals.Set("view", "exact-v2")
		}
		if moreMember > 0 {
			vals.Set("member", strconv.Itoa(moreMember))
			vals.Set("outer", outer)
		} else {
			next++
			vals.Set("page", strconv.Itoa(next))
		}
		out.NextPageURL = "/accounts/" + url.PathEscape(r.PathValue("address")) + "/activity?" + vals.Encode()
	}
	var final consensus.MigrationHistoryPageView
	finalHeight, e := g.queryMigrationHistory(r.Context(), consensus.MigrationHistoryPagePath+"0/0", &final)
	if e != nil || finalHeight < height || final.MigrationHistoryAnchor != *anchor || final.Total != initial.Total || final.Offset != 0 || final.Limit != 0 || final.Records == nil || len(final.Records) != 0 {
		writeJSON(w, 409, map[string]string{"error": "source snapshot changed during activity read"})
		return
	}
	after, e := g.activityUpperHash(r.Context(), upper, anchor)
	if e != nil || after != head {
		writeJSON(w, 409, map[string]string{"error": "upper block changed during activity read"})
		return
	}
	raw, e := marshalActivityPage(out, exact)
	if e != nil || len(raw)+1 > activityMaxResponse {
		writeJSON(w, 502, map[string]string{"error": "activity response exceeds bound"})
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = fmt.Fprintln(w, string(raw))
}
