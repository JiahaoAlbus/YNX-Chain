package payproduct

import (
	"encoding/csv"
	"encoding/json"
	"errors"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/decred/dcrd/dcrec/secp256k1/v4"
	"math"
	"strings"
	"testing"
	"time"
)

func TestMerchantReconciliationDoesNotTreatUnpaidInvoiceAsNet(t *testing.T) {
	s, merchant, invoice, payment := settlementClaimFixture(t)
	verifier := &controlledMerchantVerifier{account: merchant.PayoutAddress, binding: strings.Repeat("c", 64), now: s.now, deadline: s.now().Add(time.Minute)}
	verifier.active.Store(true)
	server := newMerchantBusinessServer(s, verifier)
	carrier := merchantQASession(t, server, merchant, "")
	check := func(net string) {
		t.Helper()
		w := merchantQARequest(server, "GET", "/v1/merchant/reconciliation.csv", "", carrier.Token, "")
		rows, err := csv.NewReader(strings.NewReader(w.Body.String())).ReadAll()
		if w.Code != 200 || err != nil || len(rows) != 2 || rows[1][0] != invoice.ID || rows[1][3] != "100" || rows[1][6] != net {
			t.Fatalf("reconciliation expected net %s: HTTP %d %q %v", net, w.Code, w.Body, err)
		}
	}
	check("0")
	if _, err := s.acceptSettlement(invoice, merchant, payment); err != nil {
		t.Fatal(err)
	}
	check("100")
}

func TestMerchantAnalyticsRejectsMissingOrChangedPaymentEvidence(t *testing.T) {
	for _, change := range []string{"missing", "wrong-intent"} {
		t.Run(change, func(t *testing.T) {
			s, m, invoice, payment := settlementClaimFixture(t)
			if _, err := s.acceptSettlement(invoice, m, payment); err != nil {
				t.Fatal(err)
			}
			if err := s.store.Update(func(data *Snapshot) error {
				row := data.Invoices[invoice.ID]
				if change == "missing" {
					row.Settlement = nil
				} else {
					evidence := *row.Settlement
					evidence.IntentID = "another-intent"
					row.Settlement = &evidence
				}
				data.Invoices[invoice.ID] = row
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			if _, err := s.Analytics(m.ID); !errors.Is(err, errOriginalPaymentEvidence) {
				t.Fatalf("unverified payment: %v", err)
			}
			verifier := &controlledMerchantVerifier{account: m.PayoutAddress, binding: strings.Repeat("c", 64), now: s.now, deadline: s.now().Add(time.Minute)}
			verifier.active.Store(true)
			server := newMerchantBusinessServer(s, verifier)
			carrier := merchantQASession(t, server, m, "")
			w := merchantQARequest(server, "GET", "/v1/merchant/analytics", "", carrier.Token, "")
			if w.Code != 409 || !strings.Contains(w.Body.String(), `"code":"MERCHANT_TOTALS_UNAVAILABLE"`) || strings.Contains(w.Body.String(), `"grossYnxt"`) {
				t.Fatalf("unverified totals HTTP: %d %s", w.Code, w.Body)
			}
			w = merchantQARequest(server, "GET", "/v1/merchant/reconciliation.csv", "", carrier.Token, "")
			if w.Code != 409 || !strings.Contains(w.Body.String(), `"code":"MERCHANT_TOTALS_UNAVAILABLE"`) || strings.Contains(w.Body.String(), "invoice_id,central_invoice_id") {
				t.Fatalf("unverified reconciliation CSV: %d %s", w.Code, w.Body)
			}
		})
	}
}

func TestMerchantAnalyticsOverflowRequiresReview(t *testing.T) {
	s, m, invoice, payment := settlementClaimFixture(t)
	if _, err := s.acceptSettlement(invoice, m, payment); err != nil {
		t.Fatal(err)
	}
	if err := s.store.Update(func(data *Snapshot) error {
		row := data.Invoices[invoice.ID]
		row.Amount = math.MaxInt64
		evidence := *row.Settlement
		evidence.Amount = row.Amount
		row.Settlement = &evidence
		data.Invoices[invoice.ID] = row
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if totals, err := s.Analytics(m.ID); err != nil || totals.GrossYNXT != math.MaxInt64 {
		t.Fatalf("valid boundary: %+v %v", totals, err)
	}
	if err := s.store.Update(func(data *Snapshot) error {
		row := data.Invoices[invoice.ID]
		row.ID, row.CentralID, row.IntentID, row.Amount = "invoice-second", "central-second", "intent-second", 1
		evidence := *row.Settlement
		evidence.InvoiceID, evidence.CentralInvoiceID, evidence.IntentID, evidence.Amount = row.ID, row.CentralID, row.IntentID, row.Amount
		row.Settlement = &evidence
		data.Invoices[row.ID] = row
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Analytics(m.ID); !errors.Is(err, errMerchantTotals) {
		t.Fatalf("overflow error: %v", err)
	}
	verifier := &controlledMerchantVerifier{account: m.PayoutAddress, binding: strings.Repeat("c", 64), now: s.now, deadline: s.now().Add(time.Minute)}
	verifier.active.Store(true)
	server := newMerchantBusinessServer(s, verifier)
	carrier := merchantQASession(t, server, m, "")
	w := merchantQARequest(server, "GET", "/v1/merchant/analytics", "", carrier.Token, "")
	if w.Code != 409 || !strings.Contains(w.Body.String(), `"code":"MERCHANT_TOTALS_UNAVAILABLE"`) {
		t.Fatalf("overflow HTTP: %d %s", w.Code, w.Body)
	}
}

// Real original Merchant router/controller/Store/provider-wrapper flow with an
// isolated authoritative-provider fixture. This does not assert chain funds.
func TestMerchantHTTPPartialRefundUsesScopedProviderAndColdSeventyReadback(t *testing.T) {
	s, m, invoice, payment := settlementClaimFixture(t)
	if _, err := s.acceptSettlement(invoice, m, payment); err != nil {
		t.Fatal(err)
	}
	request, err := s.CreateRefundRequest(WalletSession{Account: payment.Payer}, invoice.ID, 30, "original thirty partial refund", "merchant-flow-refund-thirty")
	if err != nil {
		t.Fatal(err)
	}
	provider := &fakeAuthorizedRefundPay{fakePay: s.pay.(*fakePay), created: chain.RefundRecord{ID: "original-central-refund", IntentID: invoice.IntentID, Amount: 30, Currency: NativeAsset, Status: "submitted", CreatedAt: s.now(), IdempotencyKey: "merchant-flow-submit-thirty"}}
	s.pay = provider
	verifier := &controlledMerchantVerifier{account: m.PayoutAddress, binding: strings.Repeat("c", 64), now: s.now, deadline: s.now().Add(time.Minute)}
	verifier.active.Store(true)
	server := newMerchantBusinessServer(s, verifier)
	carrier := merchantQASession(t, server, m, "")
	actor := MerchantPrincipal{Merchant: m, Account: m.PayoutAddress, Role: "owner"}
	auth := signedRefundAuthorization(s.now(), request, invoice, actor, secp256k1.PrivKeyFromBytes(bytes32(5)), "0x"+strings.Repeat("c", 64))
	raw, _ := json.Marshal(map[string]any{"authorization": auth, "idempotencyKey": "merchant-flow-submit-thirty"})
	w := merchantQARequest(server, "POST", "/v1/merchant/refunds/"+request.ID+"/submit", string(raw), carrier.Token, "")
	var submitted RefundRequest
	if w.Code != 201 || json.Unmarshal(w.Body.Bytes(), &submitted) != nil || submitted.Status != "submitted" || provider.createCalls != 1 {
		t.Fatal("normal scoped refund callee unavailable or wrong outcome", w.Code, w.Body)
	}
	// Preserve the real saved provider response while reproducing a business
	// Store that did not commit the following submitted transition.
	if err := s.store.Update(func(data *Snapshot) error {
		row := data.Refunds[request.ID]
		row.Status = "unknown"
		row.CentralRefundID = ""
		data.Refunds[request.ID] = row
		slot := hashString("YNX_PAY_ORIGINAL_REFUND_DISPATCH_V1", request.ID)
		dispatch := data.BusinessDispatches[slot]
		dispatch.Phase = "unknown"
		data.BusinessDispatches[slot] = dispatch
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	coldBefore, err := OpenStore(s.store.path, s.key)
	if err != nil {
		t.Fatal(err)
	}
	s.store = coldBefore
	server = newMerchantBusinessServer(s, verifier)
	w = merchantQARequest(server, "GET", "/v1/merchant/reconciliation.csv", "", carrier.Token, "")
	if w.Code != 409 || !strings.Contains(w.Body.String(), `"code":"MERCHANT_REFUND_OUTCOME_UNCONFIRMED"`) || strings.Contains(w.Body.String(), "invoice_id,central_invoice_id") {
		t.Fatal("unknown refund exported as final net", w.Code, w.Body)
	}
	w = merchantQARequest(server, "POST", "/v1/merchant/refunds/"+request.ID+"/refresh", `{}`, carrier.Token, "")
	var recovered RefundRequest
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &recovered) != nil || recovered.Status != "submitted" || recovered.CentralRefundID != submitted.CentralRefundID || provider.createCalls != 1 {
		t.Fatal("normal original response recovery failed", w.Code, w.Body, provider.createCalls)
	}
	provider.evidence = AuthoritativeRefundEvidence{ID: submitted.CentralRefundID, RequestID: request.ID, InvoiceID: invoice.CentralID, IntentID: invoice.IntentID, ChainID: ChainID, MerchantID: m.CentralMerchantID, MerchantAccount: m.PayoutAddress, Payer: payment.Payer, Amount: 30, Asset: NativeAsset, TransactionHash: auth.TransactionHash, BlockNumber: 101, Finality: "committed", Status: "refunded", ReceiptID: "merchant-thirty-receipt", AuditHash: strings.Repeat("d", 64), CommittedAt: s.now(), Source: "authoritative-central-pay-api", SourceAsOf: s.now(), SourceVersion: 1, Confidence: "authoritative"}
	w = merchantQARequest(server, "POST", "/v1/merchant/refunds/"+request.ID+"/refresh", `{}`, carrier.Token, "")
	if w.Code != 200 {
		t.Fatal("normal refund reconciliation unavailable", w.Code, w.Body)
	}
	cold, err := OpenStore(s.store.path, s.key)
	if err != nil {
		t.Fatal(err)
	}
	s.store = cold
	server = newMerchantBusinessServer(s, verifier)
	w = merchantQARequest(server, "GET", "/v1/merchant/state", "", carrier.Token, "")
	var state Snapshot
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &state) != nil || state.Refunds[request.ID].Status != "refunded" || state.Invoices[invoice.ID].Status != "committed" {
		t.Fatal("cold merchant state lost original money facts", w.Code, w.Body)
	}
	totals, err := paymentFinancials(state, state.Invoices[invoice.ID])
	if err != nil || totals.PaidPrincipal != 100 || totals.RefundedPrincipal != 30 || totals.NetPrincipal != 70 || totals.RefundStatus != "partial_refund" || totals.ActualFeeKnown {
		t.Fatal("partial principal/fee accounting failed", err, totals)
	}
	w = merchantQARequest(server, "GET", "/v1/merchant/reconciliation.csv", "", carrier.Token, "")
	rows, e := csv.NewReader(strings.NewReader(w.Body.String())).ReadAll()
	if w.Code != 200 || e != nil || len(rows) != 2 || rows[1][0] != invoice.ID || rows[1][5] != "30" || rows[1][6] != "70" || rows[1][10] != provider.evidence.ReceiptID {
		t.Fatal("same original CSV readback failed", w.Code, w.Body, e)
	}
	runControlledMerchantBrowser(t, s, server, m, carrier.Token, request.ID, func() int { return provider.createCalls })
	if _, err = s.CreateRefundRequest(WalletSession{Account: payment.Payer}, invoice.ID, 80, "exceeds remaining seventy", "merchant-flow-refund-eighty"); err == nil {
		t.Fatal("refund exceeded original remaining principal")
	}
	if err = s.store.Update(func(data *Snapshot) error {
		row := data.Refunds[request.ID]
		ev := *row.Evidence
		ev.IntentID = "foreign-intent"
		row.Evidence = &ev
		data.Refunds[request.ID] = row
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	w = merchantQARequest(server, "POST", "/v1/merchant/refunds/"+request.ID+"/refresh", `{}`, carrier.Token, "")
	if w.Code != 409 || !strings.Contains(w.Body.String(), `"code":"MERCHANT_REFUND_ORIGINAL_CHANGED"`) || strings.Contains(w.Body.String(), `"status":"refunded"`) || provider.createCalls != 1 {
		t.Fatal("cold mismatched refund returned success or resent", w.Code, w.Body, provider.createCalls)
	}
	w = merchantQARequest(server, "GET", "/v1/merchant/reconciliation.csv", "", carrier.Token, "")
	if w.Code != 409 || !strings.Contains(w.Body.String(), `"code":"MERCHANT_REFUND_ORIGINAL_CHANGED"`) || strings.Contains(w.Body.String(), "invoice_id,central_invoice_id") {
		t.Fatal("wrong refund evidence exported as CSV", w.Code, w.Body)
	}
	w = merchantQARequest(server, "GET", "/v1/merchant/analytics", "", carrier.Token, "")
	if w.Code != 409 || !strings.Contains(w.Body.String(), `"code":"MERCHANT_REFUND_ORIGINAL_CHANGED"`) || strings.Contains(w.Body.String(), `"netYnxt"`) {
		t.Fatal("wrong refund evidence returned merchant totals", w.Code, w.Body)
	}
	verifier.active.Store(false)
	w = merchantQARequest(server, "GET", "/v1/merchant/state", "", carrier.Token, "")
	if w.Code != 401 || strings.Contains(w.Body.String(), invoice.ID) {
		t.Fatal("revoked authority read private receipt", w.Code)
	}
}
