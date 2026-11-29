package payproduct

import (
	"context"
	"errors"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func settlementClaimFixture(t *testing.T) (*Service, Merchant, Invoice, chain.PaySettlement) {
	t.Helper()
	now := time.Date(2026, 10, 31, 10, 0, 0, 0, time.UTC)
	p := &fakePay{}
	s, _ := testService(t, p, func() time.Time { return now })
	m, _ := onboard(t, s)
	p.invoice.Merchant, p.invoice.PayoutAddress, p.invoice.Amount = m.CentralMerchantID, m.PayoutAddress, 100
	invoice, err := s.CreateInvoice(context.Background(), m, InvoiceInput{Amount: 100, ExpiresInMinutes: 30, IdempotencyKey: "receipt-original-invoice"})
	if err != nil {
		t.Fatal(err)
	}
	v := chain.PaySettlement{ID: "original-receipt-100", IntentID: invoice.IntentID, InvoiceID: invoice.CentralID, Merchant: m.CentralMerchantID, PayoutAddress: m.PayoutAddress, Payer: m.PayoutAddress, Amount: 100, Currency: NativeAsset, TransactionHash: "0x" + strings.Repeat("a", 64), BlockNumber: 100, Status: "paid", IdempotencyKey: "original-receipt-key", AuditHash: strings.Repeat("b", 64), CreatedAt: now}
	return s, m, invoice, v
}

func TestSettlementRejectsMalformedAuthoritativeReceipt(t *testing.T) {
	cases := []struct {
		name   string
		change func(*chain.PaySettlement)
	}{
		{"nonhex-transaction", func(v *chain.PaySettlement) { v.TransactionHash = "0x" + strings.Repeat("z", 64) }},
		{"nonhex-audit", func(v *chain.PaySettlement) { v.AuditHash = strings.Repeat("z", 64) }},
		{"missing-receipt-id", func(v *chain.PaySettlement) { v.ID = "" }},
		{"missing-time", func(v *chain.PaySettlement) { v.CreatedAt = time.Time{} }},
		{"missing-payer", func(v *chain.PaySettlement) { v.Payer = "" }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s, m, invoice, v := settlementClaimFixture(t)
			tc.change(&v)
			if _, err := s.acceptSettlement(invoice, m, v); err == nil {
				t.Fatal("malformed receipt marked invoice paid")
			}
			s.store.View(func(data Snapshot) error {
				if data.Invoices[invoice.ID].Status != "pending" || len(data.Deliveries) != 0 {
					t.Fatal("rejected receipt changed business/outbox")
				}
				return nil
			})
		})
	}
}

func TestSettlementClaimCannotBeReboundOrDuplicateAudit(t *testing.T) {
	for _, kind := range []string{"receipt", "transaction"} {
		t.Run(kind, func(t *testing.T) {
			s, m, invoice, v := settlementClaimFixture(t)
			original, err := s.acceptSettlement(invoice, m, v)
			if err != nil {
				t.Fatal(err)
			}
			var audits int
			s.store.View(func(data Snapshot) error { audits = len(data.Audit); return nil })
			replay, err := s.acceptSettlement(invoice, m, v)
			if err != nil || replay.Settlement.ID != original.Settlement.ID {
				t.Fatal(err)
			}
			s.store.View(func(data Snapshot) error {
				if len(data.Audit) != audits {
					t.Error("same receipt appended another committed audit")
				}
				return nil
			})
			p := s.pay.(*fakePay)
			s.pay = changedRegistrationPay{fakePay: p, changeIntent: func(v *chain.PayIntent) { v.ID = "another-intent" }, changeInvoice: func(v *chain.Invoice) { v.ID = "another-invoice" }}
			second, err := s.CreateInvoice(context.Background(), m, InvoiceInput{Amount: 100, ExpiresInMinutes: 30, IdempotencyKey: "second-invoice-registration"})
			if err != nil {
				t.Fatal(err)
			}
			v.IntentID, v.InvoiceID = second.IntentID, second.CentralID
			if kind == "receipt" {
				v.TransactionHash = "0x" + strings.Repeat("c", 64)
			} else {
				v.ID = "different-receipt-id"
			}
			if _, err = s.acceptSettlement(second, m, v); err == nil {
				t.Fatal("already claimed legacy receipt/transaction paid another invoice")
			}
			s.store.View(func(data Snapshot) error {
				if data.Invoices[second.ID].Status != "pending" {
					t.Fatal("second invoice became paid")
				}
				return nil
			})
		})
	}
}

func TestSettlementClaimDoesNotOverwriteChangedOriginalInvoice(t *testing.T) {
	s, merchant, invoice, evidence := settlementClaimFixture(t)
	if err := s.store.Update(func(data *Snapshot) error {
		current := data.Invoices[invoice.ID]
		current.Status = "expired"
		data.Invoices[invoice.ID] = current
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.acceptSettlement(invoice, merchant, evidence); err == nil || err.Error() != "original invoice changed before settlement claim" {
		t.Fatalf("changed original accepted: %v", err)
	}
	if err := s.store.View(func(data Snapshot) error {
		current := data.Invoices[invoice.ID]
		if current.Status != "expired" || current.Settlement != nil {
			t.Fatal("changed invoice overwritten")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestCommittedInvoiceReadRequiresOriginalPaymentEvidence(t *testing.T) {
	s, merchant, invoice, evidence := settlementClaimFixture(t)
	if _, err := s.acceptSettlement(invoice, merchant, evidence); err != nil {
		t.Fatal(err)
	}
	var original Invoice
	if err := s.store.View(func(data Snapshot) error { original = data.Invoices[invoice.ID]; return nil }); err != nil {
		t.Fatal(err)
	}
	if got, err := s.Invoice(context.Background(), invoice.ID); err != nil || got.Status != "committed" {
		t.Fatalf("valid original unavailable: %v", err)
	}
	for _, change := range []func(*Invoice){func(v *Invoice) { v.Settlement = nil }, func(v *Invoice) { v.Settlement.Amount++ }, func(v *Invoice) { v.Settlement.IntentID = "foreign" }, func(v *Invoice) { v.Settlement.PayoutAddress = "foreign" }, func(v *Invoice) { v.Settlement.AuditHash = "" }, func(v *Invoice) { v.Settlement.CommittedAt = time.Time{} }, func(v *Invoice) { v.Settlement.TransactionHash = "invalid" }} {
		if err := s.store.Update(func(data *Snapshot) error {
			changed := original
			if original.Settlement != nil {
				copy := *original.Settlement
				changed.Settlement = &copy
			}
			change(&changed)
			data.Invoices[invoice.ID] = changed
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		if _, err := s.Invoice(context.Background(), invoice.ID); !errors.Is(err, errOriginalPaymentEvidence) {
			t.Fatalf("invalid committed invoice returned: %v", err)
		}
		w := httptest.NewRecorder()
		NewServer(s).Handler().ServeHTTP(w, httptest.NewRequest("GET", "/v1/invoices/"+invoice.ID, nil))
		if w.Code == 200 || strings.Contains(w.Body.String(), `"status":"committed"`) {
			t.Fatal("HTTP returned invalid committed invoice", w.Code, w.Body)
		}
	}
}

func TestExpiredInvoiceReadDoesNotOverwriteConcurrentOriginal(t *testing.T) {
	for _, available := range []bool{false, true} {
		t.Run(map[bool]string{false: "provider-unavailable", true: "provider-receipt"}[available], func(t *testing.T) {
			s, _, invoice, evidence := settlementClaimFixture(t)
			s.now = func() time.Time { return invoice.ExpiresAt.Add(time.Minute) }
			provider := &paymentLossPay{fakePay: s.pay.(*fakePay), ready: available}
			provider.settlement = evidence
			provider.during = func() {
				if err := s.store.Update(func(data *Snapshot) error {
					current := data.Invoices[invoice.ID]
					current.Status = "concurrent-review"
					data.Invoices[invoice.ID] = current
					return nil
				}); err != nil {
					t.Fatal(err)
				}
			}
			s.pay = provider
			if _, err := s.Invoice(context.Background(), invoice.ID); err == nil || err.Error() != "original invoice changed before settlement claim" {
				t.Fatalf("changed original not rejected: %v", err)
			}
			if err := s.store.View(func(data Snapshot) error {
				current := data.Invoices[invoice.ID]
				if current.Status != "concurrent-review" || current.Settlement != nil {
					t.Fatal("changed invoice overwritten")
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestPendingInvoiceReadRejectsChangedOriginalAfterUnavailableEvidence(t *testing.T) {
	s, _, invoice, _ := settlementClaimFixture(t)
	provider := &paymentLossPay{fakePay: s.pay.(*fakePay)}
	provider.during = func() {
		if err := s.store.Update(func(data *Snapshot) error {
			current := data.Invoices[invoice.ID]
			current.Status = "concurrent-review"
			data.Invoices[invoice.ID] = current
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	s.pay = provider
	if _, err := s.Invoice(context.Background(), invoice.ID); !errors.Is(err, errInvoiceSnapshotChanged) {
		t.Fatalf("stale invoice returned: %v", err)
	}
	if err := s.store.View(func(data Snapshot) error {
		if data.Invoices[invoice.ID].Status != "concurrent-review" {
			t.Fatal("concurrent original changed")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestCancelledInvoiceReadDoesNotExpireOrAcceptEvidence(t *testing.T) {
	for _, available := range []bool{false, true} {
		t.Run(map[bool]string{false: "provider-unavailable", true: "provider-receipt"}[available], func(t *testing.T) {
			s, _, invoice, evidence := settlementClaimFixture(t)
			s.now = func() time.Time { return invoice.ExpiresAt.Add(time.Minute) }
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			provider := &paymentLossPay{fakePay: s.pay.(*fakePay), ready: available, during: cancel}
			provider.settlement = evidence
			s.pay = provider
			if _, err := s.Invoice(ctx, invoice.ID); !errors.Is(err, context.Canceled) {
				t.Fatalf("cancelled invoice returned a result: %v", err)
			}
			if err := s.store.View(func(data Snapshot) error {
				current := data.Invoices[invoice.ID]
				if hashJSON(current) != hashJSON(invoice) {
					t.Fatal("cancelled read changed original invoice")
				}
				return nil
			}); err != nil {
				t.Fatal(err)
			}
		})
	}
}

func TestCancelledSettlementClaimDoesNotCommitWhileStoreBusy(t *testing.T) {
	s, merchant, invoice, evidence := settlementClaimFixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	started := make(chan struct{})
	done := make(chan error, 1)
	s.store.mu.Lock()
	go func() {
		close(started)
		_, err := s.acceptSettlementContext(ctx, invoice, merchant, evidence)
		done <- err
	}()
	<-started
	cancel()
	s.store.mu.Unlock()
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled claim accepted: %v", err)
	}
	if err := s.store.View(func(data Snapshot) error {
		if hashJSON(data.Invoices[invoice.ID]) != hashJSON(invoice) {
			t.Fatal("cancelled claim changed original")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestSettlementClaimChecksPayerGuardAfterStoreWait(t *testing.T) {
	s, merchant, invoice, evidence := settlementClaimFixture(t)
	expired := false // accessed only after the Store lock is acquired
	started := make(chan struct{})
	done := make(chan error, 1)
	s.store.mu.Lock()
	go func() {
		close(started)
		_, err := s.acceptSettlementGuarded(context.Background(), invoice, merchant, evidence, func() error {
			if expired {
				return errors.New("active payer session required")
			}
			return nil
		})
		done <- err
	}()
	<-started
	expired = true
	s.store.mu.Unlock()
	if err := <-done; err == nil || err.Error() != "active payer session required" {
		t.Fatalf("expired claim accepted after store wait: %v", err)
	}
	if err := s.store.View(func(data Snapshot) error {
		if hashJSON(data.Invoices[invoice.ID]) != hashJSON(invoice) {
			t.Fatal("expired claim changed original invoice")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestSettlementColdReplayPreservesWalletProofAndRejectsReplacement(t *testing.T) {
	s, m, invoice, v := settlementClaimFixture(t)
	if _, err := s.acceptSettlement(invoice, m, v); err != nil {
		t.Fatal(err)
	}
	if err := s.store.Update(func(data *Snapshot) error {
		stored := data.Invoices[invoice.ID]
		stored.Settlement.IntentDigest = "original-wallet-digest"
		stored.Settlement.RequestNonce = "original-wallet-request"
		data.Invoices[invoice.ID] = stored
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenStore(s.store.path, s.key)
	if err != nil {
		t.Fatal(err)
	}
	s.store = reopened
	replay, err := s.acceptSettlement(invoice, m, v)
	if err != nil || replay.Settlement.IntentDigest != "original-wallet-digest" || replay.Settlement.RequestNonce != "original-wallet-request" {
		t.Fatal("cold observation overwrote original wallet proof", err)
	}
	v.ID = "replacement-money-receipt"
	v.TransactionHash = "0x" + strings.Repeat("d", 64)
	if _, err = s.acceptSettlement(invoice, m, v); err == nil {
		t.Fatal("different settlement replaced original paid fact")
	}
}
