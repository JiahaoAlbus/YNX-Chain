//go:build pay_pq

package payproduct

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"
)

func (s *NativeInvoiceIntents) Handler() http.Handler {
	mux := http.NewServeMux()
	s.mountOriginalArchiveReceipts(mux)
	mux.HandleFunc("POST /v5/pay/invoice-intents", func(w http.ResponseWriter, r *http.Request) {
		var input NativeInvoiceProductIntent
		if !nativePayBody(w, r, &input) {
			return
		}
		view, err := s.CreateInvoiceIntent(r.Context(), input, func() error { return r.Context().Err() })
		if err != nil {
			nativePayError(w, err)
			return
		}
		writeJSON(w, 202, view)
	})
	mux.HandleFunc("POST /v5/pay/invoice-intents/lookup", func(w http.ResponseWriter, r *http.Request) {
		var input NativeInvoiceProductIntent
		if !nativePayBody(w, r, &input) {
			return
		}
		view, err := s.LookupInvoiceIntent(r.Context(), input)
		if err != nil {
			nativePayError(w, err)
			return
		}
		writeJSON(w, 200, view)
	})
	mux.HandleFunc("GET /v5/pay/invoice-intents/{id}", func(w http.ResponseWriter, r *http.Request) {
		view, err := s.ReadInvoiceIntent(r.Context(), r.PathValue("id"))
		if err != nil {
			nativePayError(w, err)
			return
		}
		writeJSON(w, 200, view)
	})
	mux.HandleFunc("POST /v5/pay/invoice-intents/{id}/merchant-review", func(w http.ResponseWriter, r *http.Request) {
		var input struct{}
		if !nativePayBody(w, r, &input) {
			return
		}
		view, err := s.MerchantTermsReview(r.Context(), r.PathValue("id"))
		if err != nil {
			nativePayError(w, err)
			return
		}
		writeJSON(w, 200, view)
	})
	mux.HandleFunc("POST /v5/pay/invoice-intents/{id}/merchant-member", func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Member []byte `json:"member"`
		}
		if !nativePayBody(w, r, &input) {
			return
		}
		view, err := s.SubmitMerchantTerms(r.Context(), r.PathValue("id"), input.Member)
		if err != nil {
			nativePayError(w, err)
			return
		}
		writeJSON(w, 202, view)
	})
	mux.HandleFunc("POST /v5/pay/invoice-intents/{id}/reconcile", func(w http.ResponseWriter, r *http.Request) {
		var input struct{}
		if !nativePayBody(w, r, &input) {
			return
		}
		view, err := s.ReconcileInvoiceIntent(r.Context(), r.PathValue("id"))
		if err != nil {
			nativePayError(w, err)
			return
		}
		writeJSON(w, 200, view)
	})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		archive := strings.HasPrefix(r.URL.Path, "/v5/pay/products/")
		if r.URL.RawQuery != "" || r.URL.ForceQuery || r.URL.Fragment != "" || r.URL.RawFragment != "" ||
			archive && (!IsNativePayOriginalArchiveWireRoute(r.Method, r.URL.EscapedPath()) || r.URL.RawPath != "" && r.URL.RawPath != r.URL.EscapedPath()) || !archive && r.URL.RawPath != "" {
			nativePayError(w, errors.New("exact private native intent route required"))
			return
		}
		mux.ServeHTTP(w, r)
	})
}

// This is the normal cross-product private HTTP adapter. The explicitly supplied
// transport must carry the real service/caller authentication. Nothing in the
// request builds a Source grant; no default transport, redirect or retry exists.
type NativeInvoiceIntentClient struct{ http *NativePayHTTP }

func NewNativeInvoiceIntentClient(origin string, client *http.Client) (*NativeInvoiceIntentClient, error) {
	caller, err := NewNativePayHTTP(origin, client)
	if err != nil {
		return nil, err
	}
	if caller.client.Timeout == 0 {
		caller.client.Timeout = 15 * time.Second
	}
	return &NativeInvoiceIntentClient{caller}, nil
}
func (c *NativeInvoiceIntentClient) call(ctx context.Context, method, path string, in, out any) error {
	return c.callBounded(ctx, method, path, in, out, 2<<20)
}
func (c *NativeInvoiceIntentClient) callBounded(ctx context.Context, method, path string, in, out any, limit int64) error {
	if c == nil || c.http == nil {
		return ErrNativePayUnavailable
	}
	var raw []byte
	var err error
	if in != nil {
		raw, err = json.Marshal(in)
		if err != nil {
			return err
		}
		if len(raw) > 2<<20 {
			return errors.New("bounded product invoice request required")
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, c.http.origin+path, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.GetBody = nil
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Cache-Control", "no-store")
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	response, err := c.http.client.Do(req)
	if err != nil {
		return nativePayHTTPFailure(method, path, 0, err)
	}
	defer response.Body.Close()
	media, _, e := mime.ParseMediaType(response.Header.Get("Content-Type"))
	if e != nil || media != "application/json" || response.ContentLength > limit {
		return nativePayHTTPFailure(method, path, response.StatusCode, errors.New("bounded private invoice JSON response required"))
	}
	raw, err = io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil || int64(len(raw)) > limit {
		return nativePayHTTPFailure(method, path, response.StatusCode, errors.New("private invoice response unavailable"))
	}
	if response.StatusCode == 503 {
		return nativePayHTTPFailure(method, path, 503, ErrNativePayUnavailable)
	}
	if response.StatusCode == 409 {
		var failure struct {
			Code  string `json:"code"`
			Error string `json:"error"`
		}
		if json.Unmarshal(raw, &failure) == nil && failure.Code == "NATIVE_PAY_SETTLEMENT_ARCHIVE_UNAVAILABLE" {
			return nativePayHTTPFailure(method, path, 409, ErrNativePayOriginalArchiveUnavailable)
		}
	}
	if err = nativePayHTTPStatus(method, path, response.StatusCode); err != nil {
		return err
	}
	if err = nativePayHTTPDecode(raw, out); err != nil {
		return nativePayHTTPFailure(method, path, response.StatusCode, err)
	}
	return nil
}

// Public retained verification DATA only; the caller's real transport/Source
// owns this exact GET grant. No Wallet Member5 scope, approve, retry or current
// account snapshot can create a historical record or independent trust.
func (c *NativeInvoiceIntentClient) ReadOriginalArchive(ctx context.Context, merchant, id, nativeHash string, current func() error) (NativePayOriginalArchive, error) {
	var a NativePayOriginalArchive
	canonical, err := accountaddress.Normalize(merchant)
	if err != nil || canonical != merchant || !identifierRE.MatchString(id) || !nativePayHTTPHash(nativeHash) || current == nil {
		return a, errors.New("exact current original archive reference required")
	}
	if err = current(); err != nil {
		return a, err
	}
	if err = c.callBounded(ctx, "GET", "/v5/pay/invoices/"+merchant+"/"+id+"/originals/"+nativeHash, nil, &a, NativePayOriginalArchiveMaxBytes); err != nil {
		return NativePayOriginalArchive{}, err
	}
	if err = current(); err != nil {
		return NativePayOriginalArchive{}, err
	}
	if a.Version != "ynx.pay.native.originals/v1" || a.Digest != nativeArchiveDigest(a) || a.Original.Merchant != merchant || a.Original.InvoiceID != id || a.Original.NativeHash != nativeHash || a.Verified.NativeGrant {
		return NativePayOriginalArchive{}, errors.New("different original archive DATA returned")
	}
	return a, nil
}
func (c *NativeInvoiceIntentClient) CreateInvoiceIntent(ctx context.Context, input NativeInvoiceProductIntent, current func() error) (NativeInvoiceIntentView, error) {
	var view NativeInvoiceIntentView
	if current == nil {
		return view, ErrNativePayUnavailable
	}
	if err := current(); err != nil {
		return view, err
	}
	if err := c.call(ctx, "POST", "/v5/pay/invoice-intents", input, &view); err != nil {
		return view, err
	}
	if err := current(); err != nil {
		return NativeInvoiceIntentView{}, err
	}
	return view, validateNativeIntentReply(input, view)
}
func (c *NativeInvoiceIntentClient) LookupInvoiceIntent(ctx context.Context, input NativeInvoiceProductIntent) (NativeInvoiceIntentView, error) {
	var view NativeInvoiceIntentView
	if err := c.call(ctx, "POST", "/v5/pay/invoice-intents/lookup", input, &view); err != nil {
		return view, err
	}
	return view, validateNativeIntentReply(input, view)
}
func (c *NativeInvoiceIntentClient) ReadInvoiceIntent(ctx context.Context, id string) (NativeInvoiceIntentView, error) {
	var view NativeInvoiceIntentView
	if !nativeIntentID(id) {
		return view, errors.New("original intent ID required")
	}
	if err := c.call(ctx, "GET", "/v5/pay/invoice-intents/"+id, nil, &view); err != nil {
		return view, err
	}
	if view.IntentID != id {
		return NativeInvoiceIntentView{}, errors.New("private invoice returned a different original")
	}
	return view, validateNativeIntentReply(view.Request, view)
}
func (c *NativeInvoiceIntentClient) MerchantTermsReview(ctx context.Context, id string) (NativeMerchantTermsReview, error) {
	var view NativeMerchantTermsReview
	if !nativeIntentID(id) {
		return view, errors.New("original intent ID required")
	}
	if err := c.call(ctx, "POST", "/v5/pay/invoice-intents/"+id+"/merchant-review", struct{}{}, &view); err != nil {
		return view, err
	}
	if view.Intent.IntentID != id {
		return NativeMerchantTermsReview{}, errors.New("private review returned a different original")
	}
	if err := validateNativeIntentReply(view.Intent.Request, view.Intent); err != nil {
		return NativeMerchantTermsReview{}, err
	}
	action, err := ynxauth.DecodeAction(view.Message)
	if err != nil {
		return NativeMerchantTermsReview{}, err
	}
	payload, err := ynxauth.DecodeActionPayload(action.Kind, action.Payload)
	terms, ok := payload.(ynxauth.InvoiceTermsPayload)
	if err != nil || !ok || action.Kind != ynxauth.ActionInvoiceTerms || action.Owner != view.Intent.Merchant || action.Owner != view.Owner || hex.EncodeToString(action.ChainID) != view.Intent.Request.Genesis || strconv.FormatUint(action.NativeChainID, 10) != view.Intent.Request.NativeChainID || strconv.FormatUint(action.Nonce, 10) != view.Nonce || action.Fee != 1 || view.FeeAtoms != "1" || nativeIntentMessageHash(view.Message) != view.Intent.SigningMessageHash || hashJSON(nativeIntentView(nativeInvoiceIntentRecord{Terms: terms}).Terms) != hashJSON(view.Intent.Terms) {
		return NativeMerchantTermsReview{}, errors.New("merchant native signing message differs from original intent")
	}
	return view, nil
}
func (c *NativeInvoiceIntentClient) SubmitMerchantTerms(ctx context.Context, id string, member []byte) (NativeInvoiceIntentView, error) {
	var view NativeInvoiceIntentView
	if !nativeIntentID(id) {
		return view, errors.New("original intent ID required")
	}
	if err := c.call(ctx, "POST", "/v5/pay/invoice-intents/"+id+"/merchant-member", struct {
		Member []byte `json:"member"`
	}{member}, &view); err != nil {
		return view, err
	}
	if view.IntentID != id {
		return NativeInvoiceIntentView{}, errors.New("private invoice returned a different original")
	}
	return view, validateNativeIntentReply(view.Request, view)
}
func nativeIntentID(id string) bool {
	if len(id) != 52 || !strings.HasPrefix(id, "npi_") {
		return false
	}
	for _, c := range id[4:] {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}
func validateNativeIntentReply(request NativeInvoiceProductIntent, view NativeInvoiceIntentView) error {
	if hashJSON(request) != hashJSON(view.Request) || view.IntentID != nativeIntentSlot(request) || view.OriginalOperation != view.IntentID || view.Merchant != request.Merchant || view.Terms.Recipient != request.Recipient || view.Terms.AssetID != request.AssetID || view.Terms.UnitVersion != request.UnitVersion || view.Terms.AmountAtoms != request.AmountAtoms || (view.State != "PREPARED" && view.State != "ISSUED") {
		return errors.New("private producer returned a different original bill/Money binding")
	}
	hash, hashErr := hex.DecodeString(view.SigningMessageHash)
	if hashErr != nil || len(hash) != 32 || hex.EncodeToString(hash) != view.SigningMessageHash {
		return errors.New("original signing message identity missing")
	}
	if view.State == "ISSUED" && (!nativePayHTTPHash(view.TermsNativeHash) || !nativePayHTTPHash(view.TermsABCIHash) || view.Invoice == nil) {
		return errors.New("issued invoice lacks original proof-gated projection")
	}
	if view.Invoice == nil && (view.TermsNativeHash != "" || view.TermsABCIHash != "" || (view.Phase != "awaiting_merchant_approval" && view.Phase != "signed_not_submitted")) {
		return errors.New("private invoice original operation projection missing")
	}
	if view.Invoice != nil {
		original := map[string]string{
			"genesis": request.Genesis, "nativeChainId": request.NativeChainID,
			"merchant": request.Merchant, "invoiceId": view.Terms.InvoiceID,
			"sessionId": view.Terms.SessionID, "sourceOrder": request.SourceOrder,
			"assetId": view.Terms.AssetID, "unitVersion": view.Terms.UnitVersion,
			"principalAtoms": view.Terms.AmountAtoms, "feeRule": view.Terms.FeeRule,
			"maxFeeAtoms": view.Terms.MaxFeeAtoms, "expiresAtHeight": view.Terms.ExpiresAtHeight,
			"termsNativeHash": view.TermsNativeHash, "termsHash": view.SigningMessageHash,
		}
		for name, expected := range original {
			if actual, ok := view.Invoice[name].(string); !ok || actual != expected {
				return errors.New("private producer returned a different original invoice projection")
			}
		}
		operations, ok := view.Invoice["operations"].(map[string]any)
		termsOp, present := operations[view.TermsNativeHash].(map[string]any)
		if !ok || !present || !nativePayHTTPHash(view.TermsNativeHash) || !nativePayHTTPHash(view.TermsABCIHash) {
			return errors.New("private invoice original terms operation unavailable")
		}
		for name, expected := range map[string]string{
			"merchant": view.Merchant, "invoiceId": view.Terms.InvoiceID,
			"nativeHash": view.TermsNativeHash, "abciHash": view.TermsABCIHash,
			"kind": "invoice_terms", "owner": view.Merchant, "status": view.Phase,
		} {
			if actual, ok := termsOp[name].(string); !ok || actual != expected {
				return errors.New("private invoice original terms operation changed")
			}
		}
		memberText, memberOK := termsOp["member"].(string)
		projectedMember, projectedOK := view.Invoice["termsMember"].(string)
		envelopeText, envelopeOK := view.Invoice["termsEnvelope"].(string)
		member, decodeErr := base64.StdEncoding.Strict().DecodeString(memberText)
		transport, action, actionErr := nativePayHTTPMember(member)
		decodedMember, memberErr := ynxbatch.DecodeMember(member)
		payload, payloadErr := ynxauth.DecodeActionPayload(action.Kind, action.Payload)
		terms, termsOK := payload.(ynxauth.InvoiceTermsPayload)
		if !memberOK || !projectedOK || !envelopeOK || memberText != projectedMember || decodeErr != nil || actionErr != nil || memberErr != nil || payloadErr != nil || !termsOK ||
			base64.StdEncoding.EncodeToString(transport) != envelopeText || consensus.SignedTransactionHash(member) != view.TermsNativeHash || consensus.SignedTransactionHash(transport) != view.TermsABCIHash ||
			action.Kind != ynxauth.ActionInvoiceTerms || action.Owner != view.Merchant || hex.EncodeToString(action.ChainID) != request.Genesis || strconv.FormatUint(action.NativeChainID, 10) != request.NativeChainID ||
			nativeIntentMessageHash(decodedMember.Message) != view.SigningMessageHash || hashJSON(nativeIntentView(nativeInvoiceIntentRecord{Terms: terms}).Terms) != hashJSON(view.Terms) {
			return errors.New("private invoice original terms Member differs")
		}
		if (view.Phase != "unknown" && view.Phase != "submitted" && view.Phase != "confirmed" && view.Phase != "confirmed_failed") || (view.State == "ISSUED") != (view.Phase == "confirmed") {
			return errors.New("private invoice original terms status invalid")
		}
		amounts := make(map[string]uint64, 3)
		for _, name := range []string{"paidAtoms", "refundedAtoms", "netPaidAtoms"} {
			value, ok := view.Invoice[name].(string)
			n, err := strconv.ParseUint(value, 10, 64)
			if !ok || err != nil || strconv.FormatUint(n, 10) != value {
				return errors.New("private invoice financial projection invalid")
			}
			amounts[name] = n
		}
		paid, refunded, net := amounts["paidAtoms"], amounts["refundedAtoms"], amounts["netPaidAtoms"]
		principal, err := strconv.ParseUint(view.Terms.AmountAtoms, 10, 64)
		status, _ := view.Invoice["status"].(string)
		refundStatus, _ := view.Invoice["refundStatus"].(string)
		knownStatus := status == "awaiting_terms_finality" || status == "awaiting_wallet" || status == "unknown" || status == "confirmed_failed" || status == "committed_paid"
		knownRefund := "none"
		if refunded > 0 {
			knownRefund = "partial_refund"
			if refunded == paid {
				knownRefund = "refunded"
			}
		}
		if err != nil || !knownStatus || refunded > paid || net != paid-refunded ||
			(status == "committed_paid" && (paid != principal || view.State != "ISSUED")) ||
			(status != "committed_paid" && paid != 0) || (refundStatus != "unknown" && refundStatus != knownRefund) {
			return errors.New("private invoice financial projection invalid")
		}
		if status == "committed_paid" {
			settlementHash, _ := view.Invoice["settlementNativeHash"].(string)
			settlement, found := operations[settlementHash].(map[string]any)
			settlementText, memberOK := settlement["member"].(string)
			settlementMember, memberErr := base64.StdEncoding.Strict().DecodeString(settlementText)
			settlementTransport, settlementAction, actionErr := nativePayHTTPMember(settlementMember)
			settlementPayload, payloadErr := ynxauth.DecodeActionPayload(settlementAction.Kind, settlementAction.Payload)
			settlementTerms, termsOK := settlementPayload.(ynxauth.InvoiceSettlePayload)
			effectRaw, effectErr := json.Marshal(settlement["effect"])
			var effect consensus.PQInvoiceEffect
			if !nativePayHTTPHash(settlementHash) || !found || !memberOK || memberErr != nil || actionErr != nil || payloadErr != nil || !termsOK ||
				consensus.SignedTransactionHash(settlementMember) != settlementHash || consensus.SignedTransactionHash(settlementTransport) != settlement["abciHash"] ||
				settlementAction.Kind != ynxauth.ActionInvoiceSettle || settlementAction.Owner != settlement["owner"] ||
				hex.EncodeToString(settlementAction.ChainID) != request.Genesis || strconv.FormatUint(settlementAction.NativeChainID, 10) != request.NativeChainID ||
				settlementTerms.Merchant != view.Merchant || settlementTerms.InvoiceID != view.Terms.InvoiceID || hex.EncodeToString(settlementTerms.TermsHash) != view.SigningMessageHash || settlementTerms.Amount != principal ||
				effectErr != nil || strictJSON(effectRaw, &effect) != nil ||
				settlement["kind"] != "invoice_settle" || settlement["status"] != "confirmed" || settlement["nativeHash"] != settlementHash ||
				settlement["merchant"] != view.Merchant || settlement["invoiceId"] != view.Terms.InvoiceID ||
				effect.Kind != "invoice_settle" || effect.NativeHash != settlementHash || effect.ABCIHash != settlement["abciHash"] ||
				effect.Merchant != view.Merchant || effect.InvoiceID != view.Terms.InvoiceID || effect.SessionID != view.Terms.SessionID ||
				effect.Genesis != request.Genesis || strconv.FormatUint(effect.NativeChainID, 10) != request.NativeChainID ||
				effect.TermsHash != view.SigningMessageHash || effect.AssetID != view.Terms.AssetID || effect.UnitVersion != view.Terms.UnitVersion ||
				effect.Recipient != view.Terms.Recipient || effect.Paid != paid || effect.Principal != principal || effect.Height <= 0 {
				return errors.New("private invoice original settlement evidence unavailable")
			}
			var refundTotal uint64
			pendingRefund := false
			refundIDs := make(map[string]bool)
			for hash, rawOperation := range operations {
				operation, ok := rawOperation.(map[string]any)
				if !ok {
					return errors.New("private invoice original operation invalid")
				}
				if operation["kind"] != "invoice_refund" {
					continue
				}
				switch operation["status"] {
				case "unknown", "submitted":
					pendingRefund = true
					continue
				case "confirmed_failed":
					continue
				case "confirmed":
				default:
					return errors.New("private invoice original refund status invalid")
				}
				wireText, ok := operation["member"].(string)
				wire, wireErr := base64.StdEncoding.Strict().DecodeString(wireText)
				envelope, action, actionErr := nativePayHTTPMember(wire)
				payload, payloadErr := ynxauth.DecodeActionPayload(action.Kind, action.Payload)
				refund, refundOK := payload.(ynxauth.InvoiceRefundPayload)
				encodedEffect, effectErr := json.Marshal(operation["effect"])
				var refundEffect consensus.PQInvoiceEffect
				if !ok || wireErr != nil || actionErr != nil || payloadErr != nil || !refundOK || effectErr != nil || strictJSON(encodedEffect, &refundEffect) != nil ||
					!nativePayHTTPHash(hash) || consensus.SignedTransactionHash(wire) != hash || consensus.SignedTransactionHash(envelope) != operation["abciHash"] ||
					operation["nativeHash"] != hash || operation["merchant"] != view.Merchant || operation["invoiceId"] != view.Terms.InvoiceID || operation["owner"] != view.Merchant ||
					action.Kind != ynxauth.ActionInvoiceRefund || action.Owner != view.Merchant || hex.EncodeToString(action.ChainID) != request.Genesis || strconv.FormatUint(action.NativeChainID, 10) != request.NativeChainID ||
					refund.InvoiceID != view.Terms.InvoiceID || refund.RefundID == "" || refundIDs[refund.RefundID] || hex.EncodeToString(refund.TermsHash) != view.SigningMessageHash || "0x"+hex.EncodeToString(refund.SettlementHash) != settlementHash || refund.Amount == 0 || refund.Amount > paid-refundTotal ||
					refundEffect.Kind != "invoice_refund" || refundEffect.NativeHash != hash || refundEffect.ABCIHash != operation["abciHash"] || refundEffect.Merchant != view.Merchant || refundEffect.InvoiceID != view.Terms.InvoiceID || refundEffect.SessionID != view.Terms.SessionID ||
					refundEffect.Genesis != request.Genesis || strconv.FormatUint(refundEffect.NativeChainID, 10) != request.NativeChainID || refundEffect.TermsHash != view.SigningMessageHash || refundEffect.SettlementNativeHash != settlementHash || refundEffect.RefundID != refund.RefundID || refundEffect.Principal != refund.Amount || refundEffect.Height <= 0 {
					return errors.New("private invoice original refund evidence unavailable")
				}
				refundIDs[refund.RefundID] = true
				refundTotal += refund.Amount
			}
			if refundTotal != refunded || (refundStatus == "unknown") != pendingRefund {
				return errors.New("private invoice refund total differs from original operations")
			}
		}
	}
	// Reuse the original CORE codec for all terms, including IDs, fees and height.
	raw, _ := json.Marshal(view.Terms)
	var fields map[string]json.RawMessage
	if err := nativePayHTTPDecode(raw, &fields); err != nil {
		return err
	}
	_, err := decodeNativeTermsInput(fields)
	return err
}
