package payproduct

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/decred/dcrd/dcrec/secp256k1/v4"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type paymentLossPay struct {
	*fakePay
	writes int
	ready  bool
	during func()
}

func TestCancelledPaymentWaitingForMutationDoesNotDispatch(t *testing.T) {
	s, _, invoice, payment := settlementClaimFixture(t)
	provider := &paymentLossPay{fakePay: s.pay.(*fakePay)}
	s.pay = provider
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	started := make(chan struct{})
	done := make(chan error, 1)
	s.mutation.Lock()
	go func() {
		close(started)
		_, err := s.SubmitSettlement(ctx, invoice.ID, payment.Payer, payment.TransactionHash, "cancelled-original-key")
		done <- err
	}()
	<-started
	cancel()
	s.mutation.Unlock()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled payment was not stopped: %v", err)
	}
	if provider.writes != 0 {
		t.Fatal("cancelled payment reached provider")
	}
}

func (p *paymentLossPay) Settle(context.Context, string, string, string, string) (chain.PaySettlement, error) {
	p.writes++
	return chain.PaySettlement{}, errors.New("response lost after original operation")
}
func (p *paymentLossPay) Settlement(context.Context, string) (chain.PaySettlement, error) {
	if p.during != nil {
		p.during()
	}
	if !p.ready {
		return chain.PaySettlement{}, errors.New("original receipt unavailable")
	}
	return p.settlement, nil
}

func TestPaymentFlowUnknownColdReadNeverResubmitsAndLateFundsNeedReview(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Millisecond)
	base := &fakePay{}
	s, path := testService(t, base, func() time.Time { return now })
	m, _ := onboard(t, s)
	base.invoice.Merchant, base.invoice.PayoutAddress, base.invoice.Amount = m.CentralMerchantID, m.PayoutAddress, 100
	invoice, err := s.CreateInvoice(context.Background(), m, InvoiceInput{Amount: 100, ExpiresInMinutes: 10, IdempotencyKey: "original-hundred-invoice"})
	if err != nil {
		t.Fatal(err)
	}
	key := secp256k1.PrivKeyFromBytes(bytes32(9))
	hexAddress, _ := consensus.NativeAddress(key.PubKey().SerializeCompressed())
	account, _ := accountaddress.Encode(hexAddress)
	session := WalletSession{ID: "original-payer-session", Account: account, ProductClientID: walletProductClientID, BundleID: walletBundleID, ProductDeviceAlgorithm: walletDeviceAlgorithm, SessionBinding: strings.Repeat("a", 64), Scopes: append([]string(nil), walletScopes...), ExpiresAt: now.Add(3 * time.Minute)}
	intent, result := signedPaymentFixture(t, now, invoice, session, key)
	p := &paymentLossPay{fakePay: base}
	s.pay = p
	if _, err = s.SubmitSignedSettlement(context.Background(), session, invoice.ID, intent, result, "original-payment-operation"); err == nil {
		t.Fatal("lost response reported success")
	}
	if p.writes != 1 {
		t.Fatal("original dispatch not sent once")
	}
	cold, err := OpenStore(path, s.key)
	if err != nil {
		t.Fatal(err)
	}
	s.store = cold
	if _, err = s.SubmitSignedSettlement(context.Background(), session, invoice.ID, intent, result, "different-transport-key"); err == nil {
		t.Fatal("unknown operation reported paid")
	}
	second := session
	second.SessionBinding = strings.Repeat("b", 64)
	otherIntent, otherResult := signedPaymentFixture(t, now, invoice, second, key)
	if _, err = s.SubmitSignedSettlement(context.Background(), second, invoice.ID, otherIntent, otherResult, "different-window-key"); err == nil {
		t.Fatal("second window replaced unknown operation")
	}
	if p.writes != 1 {
		t.Fatal("unknown original operation was submitted again")
	}
	// Corrupt only this isolated fixture's phase, then restore the same record;
	// an unrecognized durable phase must never be promoted by provider readback.
	slot := paymentDispatchSlot(invoice.ID)
	if err = s.store.Update(func(data *Snapshot) error {
		record := data.BusinessDispatches[slot]
		record.Phase = "unexpected"
		data.BusinessDispatches[slot] = record
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err = s.ReconcilePaymentOutcome(context.Background(), session, invoice.ID); err == nil {
		t.Fatal("invalid original phase accepted")
	}
	if p.writes != 1 {
		t.Fatal("invalid phase resent original payment")
	}
	if err = s.store.Update(func(data *Snapshot) error {
		record := data.BusinessDispatches[slot]
		record.Phase = "unknown"
		data.BusinessDispatches[slot] = record
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	p.during = func() {
		if e := s.store.Update(func(data *Snapshot) error {
			changed := data.Invoices[invoice.ID]
			changed.Description = "changed while awaiting receipt"
			data.Invoices[invoice.ID] = changed
			return nil
		}); e != nil {
			t.Fatal(e)
		}
	}
	if _, err = s.ReconcilePaymentOutcome(context.Background(), session, invoice.ID); err == nil || err.Error() != "original payment or invoice changed during readback" {
		t.Fatalf("changed invoice returned: %v", err)
	}
	p.during = nil
	if err = s.store.Update(func(data *Snapshot) error { data.Invoices[invoice.ID] = invoice; return nil }); err != nil {
		t.Fatal(err)
	}
	cancelled, cancel := context.WithCancel(context.Background())
	p.during = cancel
	if _, err = s.ReconcilePaymentOutcome(cancelled, session, invoice.ID); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled original read returned a result: %v", err)
	}
	p.during = nil
	if p.writes != 1 {
		t.Fatal("cancelled read resent original payment")
	}
	// An assertion can expire while the original provider read is in flight.
	// Do not return even an UNKNOWN result to that expired session.
	originalNow := now
	p.during = func() { now = session.ExpiresAt }
	if _, err = s.ReconcilePaymentOutcome(context.Background(), session, invoice.ID); err == nil {
		t.Fatal("expired payer session received a payment outcome")
	}
	p.during = nil
	now = originalNow
	if p.writes != 1 {
		t.Fatal("expired read resent original payment")
	}
	now = now.Add(11 * time.Minute)
	session.ExpiresAt = now.Add(time.Minute)
	outcome, err := s.ReconcilePaymentOutcome(context.Background(), session, invoice.ID)
	if err != nil || outcome.Status != "unknown" {
		t.Fatal("unknown original identity not preserved", err)
	}
	p.ready = true
	p.settlement = chain.PaySettlement{ID: "original-settlement-receipt", IntentID: invoice.IntentID, InvoiceID: invoice.CentralID, Merchant: m.CentralMerchantID, PayoutAddress: m.PayoutAddress, Payer: account, Amount: 100, Currency: NativeAsset, TransactionHash: result.TransactionHash, BlockNumber: 100, Status: "paid", IdempotencyKey: "original-payment-operation", AuditHash: strings.Repeat("a", 64), CreatedAt: now}
	p.settlement.IdempotencyKey = "different-original-operation"
	if _, err = s.ReconcilePaymentOutcome(context.Background(), session, invoice.ID); err == nil {
		t.Fatal("foreign settlement idempotency was accepted for original payment")
	}
	if p.writes != 1 {
		t.Fatal("mismatched receipt caused another dispatch")
	}
	p.settlement.IdempotencyKey = "original-payment-operation"
	beforeExpiry := now
	p.during = func() { now = session.ExpiresAt }
	if _, err = s.ReconcilePaymentOutcome(context.Background(), session, invoice.ID); err == nil {
		t.Fatal("expired payer session accepted a provider receipt")
	}
	if err = s.store.View(func(data Snapshot) error {
		if data.Invoices[invoice.ID].Settlement != nil || data.BusinessDispatches[slot].Phase != "unknown" {
			t.Fatal("expired read changed the original payment")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	now = beforeExpiry
	p.during = nil
	p.during = func() {
		if e := s.store.Update(func(data *Snapshot) error {
			changed := data.Invoices[invoice.ID]
			changed.Status = "expired"
			data.Invoices[invoice.ID] = changed
			return nil
		}); e != nil {
			t.Fatal(e)
		}
	}
	if _, err = s.ReconcilePaymentOutcome(context.Background(), session, invoice.ID); err == nil || err.Error() != "original invoice changed before settlement claim" {
		t.Fatalf("changed original settlement accepted: %v", err)
	}
	p.during = nil
	if err = s.store.View(func(data Snapshot) error {
		if data.Invoices[invoice.ID].Status != "expired" || data.Invoices[invoice.ID].Settlement != nil {
			t.Fatal("changed invoice overwritten by receipt")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err = s.store.Update(func(data *Snapshot) error { data.Invoices[invoice.ID] = invoice; return nil }); err != nil {
		t.Fatal(err)
	}
	outcome, err = s.ReconcilePaymentOutcome(context.Background(), session, invoice.ID)
	if err != nil || outcome.Status != "late_payment_review" || outcome.Invoice.Settlement == nil || p.writes != 1 {
		t.Fatal("late money was resubmitted or silently fulfilled", err, outcome.Status)
	}
	if outcome.Invoice.Settlement.IntentDigest != result.IntentDigest || outcome.Invoice.Settlement.RequestNonce != result.RequestID {
		t.Fatal("original Wallet proof lost on recovery")
	}
	// An inconsistent local journal must not return an UNKNOWN operation next
	// to a completed invoice when the original provider cannot be read.
	if err = s.store.Update(func(data *Snapshot) error {
		record := data.BusinessDispatches[slot]
		record.Phase = "unknown"
		data.BusinessDispatches[slot] = record
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	p.ready = false
	if _, err = s.ReconcilePaymentOutcome(context.Background(), session, invoice.ID); err == nil || err.Error() != "original payment and saved settlement require reconciliation" {
		t.Fatalf("contradictory saved outcome returned: %v", err)
	}
	if p.writes != 1 {
		t.Fatal("inconsistent readback resent original payment")
	}
	if err = s.store.Update(func(data *Snapshot) error {
		record := data.BusinessDispatches[slot]
		record.Phase = "confirmed"
		data.BusinessDispatches[slot] = record
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	p.ready = true
	originalInvoice := outcome.Invoice
	for _, change := range []func(*SettlementEvidence){func(e *SettlementEvidence) { e.Amount++ }, func(e *SettlementEvidence) { e.IntentID = "foreign" }, func(e *SettlementEvidence) { e.CentralInvoiceID = "foreign" }, func(e *SettlementEvidence) { e.RequestNonce = "foreign" }, func(e *SettlementEvidence) { e.PayoutAddress = "foreign" }} {
		if err = s.store.Update(func(data *Snapshot) error {
			saved := data.Invoices[invoice.ID]
			evidence := *saved.Settlement
			change(&evidence)
			saved.Settlement = &evidence
			data.Invoices[invoice.ID] = saved
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		if _, err = s.ReconcilePaymentOutcome(context.Background(), session, invoice.ID); err == nil {
			t.Fatal("mismatched original settlement was accepted")
		}
		if err = s.store.Update(func(data *Snapshot) error { data.Invoices[invoice.ID] = originalInvoice; return nil }); err != nil {
			t.Fatal(err)
		}
	}
	if err = s.store.Update(func(data *Snapshot) error {
		saved := data.Invoices[invoice.ID]
		saved.Settlement = nil
		data.Invoices[invoice.ID] = saved
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err = s.ReconcilePaymentOutcome(context.Background(), session, invoice.ID); err == nil {
		t.Fatal("confirmed journal without its original receipt was accepted")
	}
	if p.writes != 1 {
		t.Fatal("missing confirmed receipt resent original payment")
	}
	wrong := session
	wrong.Account = m.PayoutAddress
	if _, err = s.ReconcilePaymentOutcome(context.Background(), wrong, invoice.ID); err == nil {
		t.Fatal("different payer read original outcome")
	}
}

func TestPaymentOutcomeHTTPRequiresFreshOriginalPayerProof(t *testing.T) {
	s, m, invoice, v := settlementClaimFixture(t)
	key := secp256k1.PrivKeyFromBytes(bytes32(9))
	hexAddress, _ := consensus.NativeAddress(key.PubKey().SerializeCompressed())
	account, _ := accountaddress.Encode(hexAddress)
	now := s.now()
	session := WalletSession{Account: account, ProductClientID: walletProductClientID, BundleID: walletBundleID, SessionBinding: strings.Repeat("b", 64), Scopes: append([]string(nil), walletScopes...), ExpiresAt: now.Add(time.Minute)}
	intent, result := signedPaymentFixture(t, now, invoice, session, key)
	p := &paymentLossPay{fakePay: s.pay.(*fakePay)}
	s.pay = p
	if _, err := s.SubmitSignedSettlement(context.Background(), session, invoice.ID, intent, result, "http-original-operation"); err == nil {
		t.Fatal("lost response reported paid")
	}
	server := NewServer(s)
	req := httptest.NewRequest("GET", "/v1/invoices/"+invoice.ID+"/payment-outcome", nil)
	w := httptest.NewRecorder()
	server.Handler().ServeHTTP(w, req)
	if w.Code != 401 {
		t.Fatal("anonymous outcome query accepted", w.Code)
	}
	req = httptest.NewRequest("GET", "/v1/invoices/"+invoice.ID+"/payment-outcome", nil)
	signPayGatewayRequest(t, req, nil, account, now, "fresh-http-outcome-nonce")
	w = httptest.NewRecorder()
	server.Handler().ServeHTTP(w, req)
	var outcome PaymentOutcome
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &outcome) != nil || outcome.Status != "unknown" {
		t.Fatal("original unknown not readable via normal HTTP", w.Code, w.Body)
	}
	v.Payer = account
	v.TransactionHash = result.TransactionHash
	v.Merchant = m.CentralMerchantID
	v.IdempotencyKey = "http-original-operation"
	p.settlement = v
	p.ready = true
	req = httptest.NewRequest("GET", "/v1/invoices/"+invoice.ID+"/payment-outcome", nil)
	signPayGatewayRequest(t, req, nil, account, now, "fresh-second-outcome-nonce")
	w = httptest.NewRecorder()
	server.Handler().ServeHTTP(w, req)
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &outcome) != nil || outcome.Status != "committed" || p.writes != 1 {
		t.Fatal("HTTP original readback failed or resubmitted", w.Code, w.Body)
	}
	var wire struct {
		Invoice map[string]json.RawMessage `json:"invoice"`
	}
	if json.Unmarshal(w.Body.Bytes(), &wire) != nil || string(wire.Invoice["tipAmount"]) != "0" {
		t.Fatal("original payment outcome omitted signed zero tip", w.Body)
	}
	if err := s.store.Update(func(data *Snapshot) error {
		slot := paymentDispatchSlot(invoice.ID)
		record := data.BusinessDispatches[slot]
		record.Phase = "unknown"
		data.BusinessDispatches[slot] = record
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	p.ready = false
	req = httptest.NewRequest("GET", "/v1/invoices/"+invoice.ID+"/payment-outcome", nil)
	signPayGatewayRequest(t, req, nil, account, now, "contradiction-outcome-nonce")
	w = httptest.NewRecorder()
	server.Handler().ServeHTTP(w, req)
	if w.Code != 409 || !strings.Contains(w.Body.String(), `"code":"PAYMENT_ORIGINAL_RECONCILE_REQUIRED"`) || strings.Contains(w.Body.String(), `"status":"committed"`) || p.writes != 1 {
		t.Fatalf("contradictory outcome HTTP: %d %s", w.Code, w.Body)
	}
	if err := s.store.Update(func(data *Snapshot) error {
		slot := paymentDispatchSlot(invoice.ID)
		record := data.BusinessDispatches[slot]
		record.Phase = "confirmed"
		data.BusinessDispatches[slot] = record
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	p.ready = true
	var savedInvoice Invoice
	if err := s.store.Update(func(data *Snapshot) error {
		savedInvoice = data.Invoices[invoice.ID]
		changed := savedInvoice
		ev := *changed.Settlement
		ev.Amount++
		changed.Settlement = &ev
		data.Invoices[invoice.ID] = changed
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	req = httptest.NewRequest("GET", "/v1/invoices/"+invoice.ID+"/payment-outcome", nil)
	signPayGatewayRequest(t, req, nil, account, now, "changed-settlement-outcome-nonce")
	w = httptest.NewRecorder()
	server.Handler().ServeHTTP(w, req)
	if w.Code == 200 || p.writes != 1 {
		t.Fatal("HTTP accepted mismatched original settlement or resubmitted", w.Code, w.Body)
	}
	if err := s.store.Update(func(data *Snapshot) error { data.Invoices[invoice.ID] = savedInvoice; return nil }); err != nil {
		t.Fatal(err)
	}
	refund, err := s.CreateRefundRequest(WalletSession{Account: account}, invoice.ID, 30, "original partial refund", "original-http-refund")
	if err != nil {
		t.Fatal(err)
	}
	actor := MerchantPrincipal{Merchant: m, Account: m.PayoutAddress, Role: "finance"}
	auth := signedRefundAuthorization(now, refund, invoice, actor, secp256k1.PrivKeyFromBytes(bytes32(5)), "0x"+strings.Repeat("c", 64))
	lost := &refundLostPay{&fakeAuthorizedRefundPay{fakePay: p.fakePay}}
	s.pay = lost
	if _, err = s.SubmitRefundAuthorization(context.Background(), actor, refund.ID, auth, "original-http-refund-submit"); err == nil {
		t.Fatal("lost refund acknowledgement reported success")
	}
	// The original payment-outcome reader must retain the same payment
	// provider identity; only the refund submission used the loss fixture.
	s.pay = p
	cold, err := OpenStore(s.store.path, s.key)
	if err != nil {
		t.Fatal(err)
	}
	s.store = cold
	req = httptest.NewRequest("GET", "/v1/invoices/"+invoice.ID+"/payment-outcome", nil)
	signPayGatewayRequest(t, req, nil, account, now, "fresh-refund-outcome-nonce")
	w = httptest.NewRecorder()
	server.Handler().ServeHTTP(w, req)
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &outcome) != nil || outcome.InvoiceID != invoice.ID || outcome.TransactionHash != result.TransactionHash || outcome.Financials.RefundStatus != "unknown" || outcome.Financials.RefundedPrincipal != 0 || outcome.Financials.NetPrincipal != 100 || lost.createCalls != 1 {
		t.Fatal("original HTTP payment outcome hid unknown refund or changed money", w.Code, w.Body)
	}
}
