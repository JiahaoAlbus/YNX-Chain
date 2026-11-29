package payproduct

import (
	"context"
	"errors"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/decred/dcrd/dcrec/secp256k1/v4"
	"strings"
	"sync"
	"testing"
	"time"
)

type refundLostPay struct{ *fakeAuthorizedRefundPay }

func TestCancelledRefundWaitingForMutationDoesNotDispatch(t *testing.T) {
	s, merchant, invoice, payment := settlementClaimFixture(t)
	if _, err := s.acceptSettlement(invoice, merchant, payment); err != nil {
		t.Fatal(err)
	}
	request, err := s.CreateRefundRequest(WalletSession{Account: payment.Payer}, invoice.ID, 30, "original refund", "original-refund-key")
	if err != nil {
		t.Fatal(err)
	}
	provider := &fakeAuthorizedRefundPay{fakePay: s.pay.(*fakePay)}
	s.pay = provider
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	started := make(chan struct{})
	done := make(chan error, 1)
	s.mutation.Lock()
	go func() {
		close(started)
		_, e := s.SubmitRefundAuthorization(ctx, MerchantPrincipal{Merchant: merchant, Account: merchant.PayoutAddress, Role: "finance"}, request.ID, RefundAuthorization{}, "cancelled-refund-key")
		done <- e
	}()
	<-started
	cancel()
	s.mutation.Unlock()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled refund was not stopped: %v", err)
	}
	if provider.createCalls != 0 {
		t.Fatal("cancelled refund reached provider")
	}
	if err := s.store.View(func(data Snapshot) error {
		if hashJSON(data.Refunds[request.ID]) != hashJSON(request) {
			t.Fatal("cancelled refund changed original")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestRefundRequestMissingIndexDoesNotReplaceOriginal(t *testing.T) {
	s, merchant, invoice, payment := settlementClaimFixture(t)
	if _, err := s.acceptSettlement(invoice, merchant, payment); err != nil {
		t.Fatal(err)
	}
	session := WalletSession{Account: payment.Payer}
	original, err := s.CreateRefundRequest(session, invoice.ID, 30, "original refund", "original-refund-key")
	if err != nil {
		t.Fatal(err)
	}
	if err = s.store.Update(func(data *Snapshot) error {
		delete(data.Idempotency, "refund-request:"+session.Account+":original-refund-key")
		current := data.Refunds[original.ID]
		current.Status = "unknown"
		data.Refunds[original.ID] = current
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err = s.CreateRefundRequest(session, invoice.ID, 30, "original refund", "original-refund-key"); err == nil || err.Error() != "original refund request requires recovery" {
		t.Fatalf("missing index not rejected: %v", err)
	}
	if err = s.store.View(func(data Snapshot) error {
		if len(data.Refunds) != 1 || data.Refunds[original.ID].Status != "unknown" {
			t.Fatal("original refund was replaced")
		}
		if _, exists := data.Idempotency["refund-request:"+session.Account+":original-refund-key"]; exists {
			t.Fatal("original index fabricated")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestRefundRequestOriginalReceiptMustRemainBound(t *testing.T) {
	for _, change := range []string{"missing", "invoice", "payer", "amount", "id"} {
		t.Run(change, func(t *testing.T) {
			s, merchant, invoice, payment := settlementClaimFixture(t)
			if _, err := s.acceptSettlement(invoice, merchant, payment); err != nil {
				t.Fatal(err)
			}
			session := WalletSession{Account: payment.Payer}
			request, err := s.CreateRefundRequest(session, invoice.ID, 30, "original refund", "original-refund-key")
			if err != nil {
				t.Fatal(err)
			}
			replay, err := s.CreateRefundRequest(session, invoice.ID, 30, "original refund", "original-refund-key")
			if err != nil || replay.ID != request.ID {
				t.Fatalf("original replay failed: %+v %v", replay, err)
			}
			if err = s.store.Update(func(data *Snapshot) error {
				r := data.Refunds[request.ID]
				switch change {
				case "missing":
					delete(data.Refunds, request.ID)
					return nil
				case "invoice":
					r.InvoiceID = "other"
				case "payer":
					r.Payer = "other"
				case "amount":
					r.Amount++
				case "id":
					r.ID = "other"
				}
				data.Refunds[request.ID] = r
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			if _, err = s.CreateRefundRequest(session, invoice.ID, 30, "original refund", "original-refund-key"); err == nil || err.Error() != "original refund request requires recovery" {
				t.Fatalf("wrong result: %v", err)
			}
			if err = s.store.View(func(data Snapshot) error {
				if len(data.Refunds) != map[bool]int{true: 0, false: 1}[change == "missing"] {
					t.Fatal("refund record replaced")
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
		})
	}
}

type refundCancelAfterResponse struct {
	*fakeAuthorizedRefundPay
	cancel context.CancelFunc
}

func (p *refundCancelAfterResponse) CreateAuthorizedRefund(ctx context.Context, input AuthorizedRefundSubmission) (chain.RefundRecord, error) {
	result, err := p.fakeAuthorizedRefundPay.CreateAuthorizedRefund(ctx, input)
	p.cancel()
	return result, err
}

func TestRefundSavedProviderResponseColdRecoveryWithoutResend(t *testing.T) {
	s, m, invoice, payment := settlementClaimFixture(t)
	if _, err := s.acceptSettlement(invoice, m, payment); err != nil {
		t.Fatal(err)
	}
	request, err := s.CreateRefundRequest(WalletSession{Account: payment.Payer}, invoice.ID, 30, "original partial", "saved-response-request")
	if err != nil {
		t.Fatal(err)
	}
	actor := MerchantPrincipal{Merchant: m, Account: m.PayoutAddress, Role: "finance"}
	auth := signedRefundAuthorization(s.now(), request, invoice, actor, secp256k1.PrivKeyFromBytes(bytes32(5)), "0x"+strings.Repeat("c", 64))
	ctx, cancel := context.WithCancel(context.Background())
	provider := &refundCancelAfterResponse{fakeAuthorizedRefundPay: &fakeAuthorizedRefundPay{fakePay: s.pay.(*fakePay), created: chain.RefundRecord{ID: "saved-central-refund", IntentID: invoice.IntentID, Amount: 30, Currency: invoice.Asset, Status: "submitted", IdempotencyKey: "saved-original-submit"}}, cancel: cancel}
	admission := &merchantAdmission{account: actor.Account, merchantID: m.ID, binding: "original-session"}
	s.pay = &merchantGuardedPay{original: provider, service: s, base: s, admission: admission}
	if _, err = s.SubmitRefundAuthorization(ctx, actor, request.ID, auth, "saved-original-submit"); err == nil {
		t.Fatal("cancelled call claimed success")
	}
	cold, err := OpenStore(s.store.path, s.key)
	if err != nil {
		t.Fatal(err)
	}
	s.store = cold
	providerSlot := hashString("YNX_MERCHANT_PROVIDER_DISPATCH_V2", m.ID, "refund.authorized", "saved-original-submit")
	var retained BusinessDispatchRecord
	if err = s.store.Update(func(data *Snapshot) error {
		retained = data.BusinessDispatches[providerSlot]
		missing := retained
		missing.Phase = "recovery_required"
		missing.ResultCipher = ""
		data.BusinessDispatches[providerSlot] = missing
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	unknown, err := s.RefreshRefund(context.Background(), actor, request.ID)
	if err != nil || unknown.Status != "unknown" || provider.createCalls != 1 {
		t.Fatal("missing provider reply did not remain unknown", unknown, err)
	}
	if err = s.store.Update(func(data *Snapshot) error { data.BusinessDispatches[providerSlot] = retained; return nil }); err != nil {
		t.Fatal(err)
	}
	admission.binding = "other-session"
	if _, err = s.RefreshRefund(context.Background(), actor, request.ID); err == nil {
		t.Fatal("different session recovered original response")
	}
	admission.binding = "original-session"
	result, err := s.RefreshRefund(context.Background(), actor, request.ID)
	if err != nil || result.Status != "submitted" || result.CentralRefundID != "saved-central-refund" || provider.createCalls != 1 {
		t.Fatal("original response not recovered", result, err, provider.createCalls)
	}
	var snapshot Snapshot
	if err = s.store.View(func(data Snapshot) error { snapshot = data; return nil }); err != nil {
		t.Fatal(err)
	}
	totals, err := paymentFinancials(snapshot, snapshot.Invoices[invoice.ID])
	if err != nil || totals.RefundedPrincipal != 0 || totals.NetPrincipal != 100 {
		t.Fatal("unconfirmed response counted as refund", totals, err)
	}
}

type refundReadRacePay struct {
	*fakeAuthorizedRefundPay
	during func()
}
type refundSubmitRacePay struct {
	*fakeAuthorizedRefundPay
	during func()
}

func (p *refundSubmitRacePay) CreateAuthorizedRefund(ctx context.Context, input AuthorizedRefundSubmission) (chain.RefundRecord, error) {
	result, err := p.fakeAuthorizedRefundPay.CreateAuthorizedRefund(ctx, input)
	p.during()
	return result, err
}

func TestRefundSubmitKeepsUnknownWhenOriginalChangesDuringDispatch(t *testing.T) {
	for _, change := range []string{"invoice", "request", "dispatch"} {
		t.Run(change, func(t *testing.T) {
			s, m, invoice, v := settlementClaimFixture(t)
			if _, err := s.acceptSettlement(invoice, m, v); err != nil {
				t.Fatal(err)
			}
			request, err := s.CreateRefundRequest(WalletSession{Account: v.Payer}, invoice.ID, 30, "original refund", "race-refund-request")
			if err != nil {
				t.Fatal(err)
			}
			actor := MerchantPrincipal{Merchant: m, Account: m.PayoutAddress, Role: "finance"}
			auth := signedRefundAuthorization(s.now(), request, invoice, actor, secp256k1.PrivKeyFromBytes(bytes32(5)), "0x"+strings.Repeat("c", 64))
			base := &fakeAuthorizedRefundPay{fakePay: s.pay.(*fakePay), created: chain.RefundRecord{ID: "central-refund-race", IntentID: invoice.IntentID, Amount: request.Amount, Currency: invoice.Asset, Status: "submitted", IdempotencyKey: "race-refund-submit"}}
			p := &refundSubmitRacePay{fakeAuthorizedRefundPay: base, during: func() {
				if err := s.store.Update(func(data *Snapshot) error {
					switch change {
					case "invoice":
						current := data.Invoices[invoice.ID]
						current.MerchantID = "other-merchant"
						data.Invoices[invoice.ID] = current
					case "request":
						current := data.Refunds[request.ID]
						current.Reason = "changed while awaiting provider"
						data.Refunds[request.ID] = current
					case "dispatch":
						slot := hashString("YNX_PAY_ORIGINAL_REFUND_DISPATCH_V1", request.ID)
						current := data.BusinessDispatches[slot]
						current.IdempotencyKey = "different-key"
						data.BusinessDispatches[slot] = current
					}
					return nil
				}); err != nil {
					t.Fatal(err)
				}
			}}
			s.pay = p
			if _, err := s.SubmitRefundAuthorization(context.Background(), actor, request.ID, auth, "race-refund-submit"); err == nil {
				t.Fatal("changed original was accepted")
			}
			if err := s.store.View(func(data Snapshot) error {
				if data.Refunds[request.ID].Status != "unknown" || data.Refunds[request.ID].CentralRefundID != "" {
					t.Fatal("unknown original overwritten")
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			if _, err := s.SubmitRefundAuthorization(context.Background(), actor, request.ID, auth, "replacement-refund"); err == nil || base.createCalls != 1 {
				t.Fatal("unknown original was resent")
			}
		})
	}
}

func (p *refundReadRacePay) RefundEvidence(ctx context.Context, id string) (AuthoritativeRefundEvidence, error) {
	p.during()
	return p.fakeAuthorizedRefundPay.RefundEvidence(ctx, id)
}

func (p *refundLostPay) CreateAuthorizedRefund(_ context.Context, input AuthorizedRefundSubmission) (chain.RefundRecord, error) {
	p.createCalls++
	p.submission = input
	return chain.RefundRecord{}, errors.New("remote accepted; response lost")
}

func TestRefundSubmissionRequiresOriginalMerchantInvoice(t *testing.T) {
	for _, change := range []string{"missing", "wrong-id", "wrong-merchant"} {
		t.Run(change, func(t *testing.T) {
			s, m, invoice, v := settlementClaimFixture(t)
			if _, err := s.acceptSettlement(invoice, m, v); err != nil {
				t.Fatal(err)
			}
			request, err := s.CreateRefundRequest(WalletSession{Account: v.Payer}, invoice.ID, 30, "original refund", "original-refund-request")
			if err != nil {
				t.Fatal(err)
			}
			actor := MerchantPrincipal{Merchant: m, Account: m.PayoutAddress, Role: "finance"}
			auth := signedRefundAuthorization(s.now(), request, invoice, actor, secp256k1.PrivKeyFromBytes(bytes32(5)), "0x"+strings.Repeat("c", 64))
			p := &fakeAuthorizedRefundPay{fakePay: s.pay.(*fakePay)}
			s.pay = p
			if err := s.store.Update(func(data *Snapshot) error {
				switch change {
				case "missing":
					delete(data.Invoices, invoice.ID)
				case "wrong-id":
					changed := data.Invoices[invoice.ID]
					changed.ID = "another-invoice"
					data.Invoices[invoice.ID] = changed
				case "wrong-merchant":
					changed := data.Invoices[invoice.ID]
					changed.MerchantID = "another-merchant"
					data.Invoices[invoice.ID] = changed
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
			if _, err := s.SubmitRefundAuthorization(context.Background(), actor, request.ID, auth, "original-refund-submit"); err == nil || err.Error() != "original refund invoice requires recovery" {
				t.Fatalf("original invoice mismatch not refused: %v", err)
			}
			if p.createCalls != 0 {
				t.Fatal("refund submitted without its original merchant invoice")
			}
			if err := s.store.View(func(data Snapshot) error {
				if data.Refunds[request.ID].Status != "requested" {
					t.Fatal("original refund state changed")
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestRefundUnknownColdStoreCannotBeReleasedOrResent(t *testing.T) {
	s, m, invoice, v := settlementClaimFixture(t)
	if _, err := s.acceptSettlement(invoice, m, v); err != nil {
		t.Fatal(err)
	}
	session := WalletSession{Account: v.Payer}
	request, err := s.CreateRefundRequest(session, invoice.ID, 30, "partial original refund", "refund-original-thirty")
	if err != nil {
		t.Fatal(err)
	}
	now := s.now()
	actor := MerchantPrincipal{Merchant: m, Account: m.PayoutAddress, Role: "finance"}
	auth := signedRefundAuthorization(now, request, invoice, actor, secp256k1.PrivKeyFromBytes(bytes32(5)), "0x"+strings.Repeat("c", 64))
	base := s.pay.(*fakePay)
	p := &refundLostPay{&fakeAuthorizedRefundPay{fakePay: base}}
	s.pay = p
	if _, err = s.SubmitRefundAuthorization(context.Background(), actor, request.ID, auth, "original-refund-operation"); err == nil {
		t.Fatal("lost refund response reported success")
	}
	cold, err := OpenStore(s.store.path, s.key)
	if err != nil {
		t.Fatal(err)
	}
	s.store = cold
	if _, err = s.SubmitRefundAuthorization(context.Background(), actor, request.ID, auth, "replacement-refund-key"); err == nil {
		t.Fatal("unknown refund was reopened")
	}
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err = s.RefreshRefund(cancelled, actor, request.ID); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled unknown read returned a result: %v", err)
	}
	outcome, err := s.RefreshRefund(context.Background(), actor, request.ID)
	if err != nil || outcome.Status != "unknown" || outcome.RefundTransactionHash != auth.TransactionHash || outcome.Amount != 30 || p.createCalls != 1 {
		t.Fatal("unknown original refund identity lost", err)
	}
	var totals PaymentFinancials
	if err = s.store.View(func(data Snapshot) error {
		var e error
		totals, e = paymentFinancials(data, data.Invoices[invoice.ID])
		return e
	}); err != nil || totals.RefundStatus != "unknown" || totals.RefundedPrincipal != 0 || totals.NetPrincipal != 100 {
		t.Fatal("cold original refund uncertainty was hidden or counted as returned money", err, totals)
	}
	if _, err = s.CreateRefundRequest(session, invoice.ID, 80, "cannot overrefund unknown original", "refund-eighty-after-unknown"); err == nil {
		t.Fatal("unknown refund released remaining principal")
	}
	analytics, err := s.Analytics(m.ID)
	if err != nil || analytics.RefundedYNXT != 0 || analytics.NetYNXT != 100 {
		t.Fatal("unknown refund counted as returned money", err)
	}
}

func TestConcurrentRefundPrincipalReservationUsesIntegerBounds(t *testing.T) {
	s, m, invoice, v := settlementClaimFixture(t)
	if _, err := s.acceptSettlement(invoice, m, v); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	results := make(chan error, 2)
	for _, key := range []string{"first-eighty-refund", "second-eighty-refund"} {
		wg.Add(1)
		go func(k string) {
			defer wg.Done()
			_, err := s.CreateRefundRequest(WalletSession{Account: v.Payer}, invoice.ID, 80, "concurrent refund request", k)
			results <- err
		}(key)
	}
	wg.Wait()
	close(results)
	success := 0
	for err := range results {
		if err == nil {
			success++
		}
	}
	if success != 1 {
		t.Fatal("concurrent refunds overreserved principal", success)
	}
}

func TestRefundThirtyColdReadKeepsNetSeventy(t *testing.T) {
	s, m, invoice, v := settlementClaimFixture(t)
	if _, err := s.acceptSettlement(invoice, m, v); err != nil {
		t.Fatal(err)
	}
	request, err := s.CreateRefundRequest(WalletSession{Account: v.Payer}, invoice.ID, 30, "original partial refund", "thirty-original-request")
	if err != nil {
		t.Fatal(err)
	}
	actor := MerchantPrincipal{Merchant: m, Account: m.PayoutAddress, Role: "finance"}
	now := s.now()
	auth := signedRefundAuthorization(now, request, invoice, actor, secp256k1.PrivKeyFromBytes(bytes32(5)), "0x"+strings.Repeat("c", 64))
	p := &fakeAuthorizedRefundPay{fakePay: s.pay.(*fakePay), created: chain.RefundRecord{ID: "central-thirty-refund", IntentID: invoice.IntentID, Amount: 30, Currency: NativeAsset, Status: "submitted", IdempotencyKey: "original-thirty-submit", CreatedAt: now}}
	s.pay = p
	submitted, err := s.SubmitRefundAuthorization(context.Background(), actor, request.ID, auth, "original-thirty-submit")
	if err != nil {
		t.Fatal(err)
	}
	p.evidence = AuthoritativeRefundEvidence{ID: submitted.CentralRefundID, RequestID: request.ID, InvoiceID: invoice.CentralID, IntentID: invoice.IntentID, ChainID: ChainID, MerchantID: m.CentralMerchantID, MerchantAccount: actor.Account, Payer: v.Payer, Amount: 30, Asset: NativeAsset, TransactionHash: auth.TransactionHash, BlockNumber: 101, Finality: "committed", Status: "refunded", ReceiptID: "original-refund-receipt", AuditHash: strings.Repeat("d", 64), CommittedAt: now.Add(time.Second), Source: "authoritative-central-pay-api", SourceAsOf: now.Add(time.Second), SourceVersion: 1, Confidence: "authoritative"}
	wrong := p.evidence
	wrong.Payer = "wrong-destination"
	p.evidence = wrong
	if _, err = s.RefreshRefund(context.Background(), actor, request.ID); err == nil {
		t.Fatal("refund to wrong destination accepted")
	}
	p.evidence.Payer = v.Payer
	cancelled, cancel := context.WithCancel(context.Background())
	s.pay = &refundReadRacePay{fakeAuthorizedRefundPay: p, during: cancel}
	if _, err = s.RefreshRefund(cancelled, actor, request.ID); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled refund evidence was accepted: %v", err)
	}
	if err = s.store.View(func(data Snapshot) error {
		if data.Refunds[request.ID].Status != "submitted" || data.Refunds[request.ID].Evidence != nil {
			t.Fatal("cancelled read changed refund")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	originalReason := submitted.Reason
	s.pay = &refundReadRacePay{fakeAuthorizedRefundPay: p, during: func() {
		if e := s.store.Update(func(data *Snapshot) error {
			changed := data.Refunds[request.ID]
			changed.Reason = "concurrent original case change"
			data.Refunds[request.ID] = changed
			return nil
		}); e != nil {
			t.Fatal(e)
		}
	}}
	if _, err = s.RefreshRefund(context.Background(), actor, request.ID); err == nil {
		t.Fatal("concurrent original refund change was overwritten")
	}
	if err = s.store.View(func(data Snapshot) error {
		changed := data.Refunds[request.ID]
		if changed.Reason != "concurrent original case change" || changed.Status != "submitted" || changed.Evidence != nil {
			t.Fatal("changed original refund was replaced")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err = s.store.Update(func(data *Snapshot) error {
		changed := data.Refunds[request.ID]
		changed.Reason = originalReason
		data.Refunds[request.ID] = changed
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	s.pay = p
	if _, err = s.RefreshRefund(context.Background(), actor, request.ID); err != nil {
		t.Fatal(err)
	}
	cold, err := OpenStore(s.store.path, s.key)
	if err != nil {
		t.Fatal(err)
	}
	s.store = cold
	replay, err := s.RefreshRefund(context.Background(), actor, request.ID)
	if err != nil || replay.Status != "refunded" || p.createCalls != 1 {
		t.Fatal("cold refund replay changed original outcome", err)
	}
	if completed, err := s.SubmitRefundAuthorization(context.Background(), actor, request.ID, auth, "original-thirty-submit"); err != nil || completed.Status != "refunded" || p.createCalls != 1 {
		t.Fatalf("valid completed refund could not be read: %v", err)
	}
	if err = s.store.View(func(data Snapshot) error {
		bill := data.Invoices[invoice.ID]
		out, e := paymentFinancials(data, bill)
		if e != nil || out.NetPrincipal != 70 {
			t.Fatalf("original refund not counted: %+v %v", out, e)
		}
		for _, change := range []func(*SettlementEvidence){func(v *SettlementEvidence) { v.Amount++ }, func(v *SettlementEvidence) { v.IntentID = "other" }, func(v *SettlementEvidence) { v.PayoutAddress = "other" }} {
			altered := bill
			evidence := *bill.Settlement
			change(&evidence)
			altered.Settlement = &evidence
			if _, e = paymentFinancials(data, altered); e == nil {
				t.Fatal("mismatched original payment counted")
			}
		}
		missing := bill
		missing.Settlement = nil
		if _, e = paymentFinancials(data, missing); e == nil {
			t.Fatal("refund without original payment evidence hidden")
		}
		copies := make(map[string]RefundRequest, len(data.Refunds))
		for id, value := range data.Refunds {
			copies[id] = value
		}
		data.Refunds = copies
		for _, change := range []func(*AuthoritativeRefundEvidence){func(v *AuthoritativeRefundEvidence) { v.InvoiceID = "other" }, func(v *AuthoritativeRefundEvidence) { v.IntentID = "other" }, func(v *AuthoritativeRefundEvidence) { v.Amount++ }, func(v *AuthoritativeRefundEvidence) { v.TransactionHash = "other" }, func(v *AuthoritativeRefundEvidence) { v.AuditHash = "" }, func(v *AuthoritativeRefundEvidence) { v.SourceAsOf = time.Time{} }} {
			r := data.Refunds[request.ID]
			evidence := *r.Evidence
			change(&evidence)
			r.Evidence = &evidence
			data.Refunds[request.ID] = r
			if _, e = paymentFinancials(data, bill); e == nil {
				t.Fatal("mismatched original refund counted")
			}
			data.Refunds[request.ID] = replay
		}
		duplicate := replay
		duplicate.ID = "another-refund"
		duplicate.InvoiceID = "another-invoice"
		data.Refunds[duplicate.ID] = duplicate
		if _, e = paymentFinancials(data, bill); e == nil {
			t.Fatal("refund receipt reused by another invoice was counted")
		}
		delete(data.Refunds, duplicate.ID)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	a, err := s.Analytics(m.ID)
	if err != nil || a.GrossYNXT != 100 || a.RefundedYNXT != 30 || a.NetYNXT != 70 {
		t.Fatal("100/30/70 readback failed", err, a)
	}
	if err = s.store.Update(func(data *Snapshot) error {
		r := data.Refunds[request.ID]
		ev := *r.Evidence
		ev.IntentID = "other-intent"
		r.Evidence = &ev
		data.Refunds[request.ID] = r
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Analytics(m.ID); err == nil {
		t.Fatal("merchant totals counted refund for another intent")
	}
	if _, err = s.RefreshRefund(context.Background(), actor, request.ID); err == nil {
		t.Fatal("cold refund read accepted evidence for another intent")
	}
	if _, err = s.SubmitRefundAuthorization(context.Background(), actor, request.ID, auth, "original-thirty-submit"); err == nil {
		t.Fatal("completed refund submission returned mismatched evidence")
	}
	if err = s.store.Update(func(data *Snapshot) error {
		row := data.Refunds[request.ID]
		row.Evidence = nil
		data.Refunds[request.ID] = row
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err = s.SubmitRefundAuthorization(context.Background(), actor, request.ID, auth, "original-thirty-submit"); err == nil {
		t.Fatal("completed refund submission returned missing evidence")
	}
	if p.createCalls != 1 {
		t.Fatal("invalid original caused a refund resend")
	}
}
