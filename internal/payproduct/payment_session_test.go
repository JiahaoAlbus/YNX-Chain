package payproduct

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestPaymentSessionRejectsChangedOriginalSettlement(t *testing.T) {
	s, merchant, invoice, payment := settlementClaimFixture(t)
	input := PaymentSessionInput{InvoiceID: invoice.ID, SourceOrder: "original-order-evidence"}
	if _, err := s.OpenPaymentSession(context.Background(), merchant, input); err != nil {
		t.Fatal(err)
	}
	if _, err := s.acceptSettlement(invoice, merchant, payment); err != nil {
		t.Fatal(err)
	}
	read, err := s.PaymentSession(context.Background(), merchant, input.SourceOrder)
	if err != nil || read.Status != "committed" || read.ID != invoice.IntentID {
		t.Fatalf("original committed session: %+v %v", read, err)
	}
	if err = s.store.Update(func(data *Snapshot) error {
		row := data.Invoices[invoice.ID]
		evidence := *row.Settlement
		evidence.IntentID = "another-original-intent"
		row.Settlement = &evidence
		data.Invoices[invoice.ID] = row
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err = s.PaymentSession(context.Background(), merchant, input.SourceOrder); !errors.Is(err, errOriginalPaymentEvidence) {
		t.Fatalf("read accepted changed evidence: %v", err)
	}
	if _, err = s.OpenPaymentSession(context.Background(), merchant, input); !errors.Is(err, errOriginalPaymentEvidence) {
		t.Fatalf("replay accepted changed evidence: %v", err)
	}
	reopened, err := OpenStore(s.store.path, s.key)
	if err != nil {
		t.Fatal(err)
	}
	s.store = reopened
	if _, err = s.PaymentSession(context.Background(), merchant, input.SourceOrder); !errors.Is(err, errOriginalPaymentEvidence) {
		t.Fatalf("cold read accepted changed evidence: %v", err)
	}
}

func TestPaymentSessionHTTPSignsSameCanonicalOriginalInvoice(t *testing.T) {
	s, merchant, _, server := merchantBusinessQA(t)
	zone := time.FixedZone("isolated-plus-eight", 8*60*60)
	s.now = func() time.Time { return time.Now().In(zone) }
	provider := s.pay.(*fakePay)
	provider.invoice.Merchant, provider.invoice.PayoutAddress, provider.invoice.Amount = merchant.CentralMerchantID, merchant.PayoutAddress, 100
	carrier := merchantQASession(t, server, merchant, "")
	w := merchantQARequest(server, "POST", "/v1/merchant/invoices", `{"amount":100,"expiresInMinutes":30,"idempotencyKey":"session-wire-invoice"}`, carrier.Token, "")
	var invoice Invoice
	if w.Code != 201 || json.Unmarshal(w.Body.Bytes(), &invoice) != nil {
		t.Fatalf("invoice %d %s", w.Code, w.Body)
	}
	var storedBefore []byte
	if err := s.store.View(func(data Snapshot) error {
		var e error
		storedBefore, e = json.Marshal(data.Invoices[invoice.ID])
		return e
	}); err != nil {
		t.Fatal(err)
	}
	body, _ := json.Marshal(PaymentSessionInput{InvoiceID: invoice.ID, SourceOrder: "session-original-order"})
	w = merchantQARequest(server, "POST", "/v1/merchant/payment-sessions", string(body), carrier.Token, "")
	var session PaymentSession
	var outer struct {
		Invoice map[string]json.RawMessage `json:"invoice"`
	}
	if w.Code != 201 || json.Unmarshal(w.Body.Bytes(), &session) != nil || json.Unmarshal(w.Body.Bytes(), &outer) != nil {
		t.Fatalf("session %d %s", w.Code, w.Body)
	}
	public, _ := hex.DecodeString(merchant.InvoiceSigningPublicKey)
	if err := VerifyPaymentSession(session, merchant.ID, public); err != nil {
		t.Fatal(err)
	}
	if string(outer.Invoice["tipAmount"]) != "0" || !strings.HasSuffix(session.Invoice.CreatedAt.Format(time.RFC3339Nano), "Z") {
		t.Fatal("outer invoice is not canonical")
	}
	decoded, err := base64.RawStdEncoding.DecodeString(session.SignedPayload)
	if err != nil {
		t.Fatal(err)
	}
	var inner struct {
		Session struct {
			Invoice map[string]json.RawMessage `json:"invoice"`
		} `json:"session"`
	}
	if json.Unmarshal(decoded, &inner) != nil || !reflect.DeepEqual(inner.Session.Invoice, outer.Invoice) {
		t.Fatal("signed and outer invoice differ")
	}
	if err := s.store.View(func(data Snapshot) error {
		stored := data.Invoices[invoice.ID]
		after, e := json.Marshal(stored)
		if e != nil || string(after) != string(storedBefore) || stored.Signature != invoice.Signature {
			t.Fatal("session projection changed original Store")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	beforeIntent, beforeInvoice := provider.intentCalls, provider.invoiceCalls
	reopened, err := OpenStore(s.store.path, s.key)
	if err != nil {
		t.Fatal(err)
	}
	s.store = reopened
	w = merchantQARequest(server, "GET", "/v1/merchant/payment-sessions/session-original-order", "", carrier.Token, "")
	var recovered PaymentSession
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &recovered) != nil || recovered.ID != session.ID || recovered.SignedPayload != session.SignedPayload || recovered.Signature != session.Signature || VerifyPaymentSession(recovered, merchant.ID, public) != nil || provider.intentCalls != beforeIntent || provider.invoiceCalls != beforeInvoice {
		t.Fatalf("original session recovery %d %s", w.Code, w.Body)
	}
}

func TestPaymentSessionStillVerifiesLegacySignedDescriptor(t *testing.T) {
	s, merchant, invoice, _ := settlementClaimFixture(t)
	session, err := s.OpenPaymentSession(context.Background(), merchant, PaymentSessionInput{InvoiceID: invoice.ID, SourceOrder: "legacy-signed-order"})
	if err != nil {
		t.Fatal(err)
	}
	session.SignedPayload, session.Signature = "", ""
	legacy, err := json.Marshal(struct {
		Domain  string         `json:"domain"`
		Session PaymentSession `json:"session"`
	}{"YNX_PAY_SESSION_V1", session})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(legacy), `"tipAmount"`) {
		t.Fatal("legacy descriptor must omit zero tip")
	}
	keyText, err := s.open(merchant.InvoiceSigningPrivateCipher)
	if err != nil {
		t.Fatal(err)
	}
	private, err := base64.RawStdEncoding.DecodeString(keyText)
	if err != nil {
		t.Fatal(err)
	}
	defer clear(private)
	session.SignedPayload = base64.RawStdEncoding.EncodeToString(legacy)
	session.Signature = hex.EncodeToString(ed25519.Sign(ed25519.PrivateKey(private), legacy))
	public, _ := hex.DecodeString(merchant.InvoiceSigningPublicKey)
	if err = VerifyPaymentSession(session, merchant.ID, public); err != nil {
		t.Fatalf("original descriptor rejected: %v", err)
	}
}

func TestOpenPaymentSessionBindsOriginalOrderAliasesAndColdRead(t *testing.T) {
	now := time.Date(2026, 10, 31, 1, 0, 0, 0, time.UTC)
	pay := &fakePay{}
	service, path := testService(t, pay, func() time.Time { return now })
	merchant, _ := onboard(t, service)
	pay.invoice.Merchant, pay.invoice.PayoutAddress, pay.invoice.Amount = merchant.CentralMerchantID, merchant.PayoutAddress, 100
	invoice, err := service.CreateInvoice(context.Background(), merchant, InvoiceInput{Amount: 100, ExpiresInMinutes: 30, IdempotencyKey: "session-invoice-100"})
	if err != nil {
		t.Fatal(err)
	}
	var original PaymentSession
	for _, alias := range []string{invoice.ID, invoice.CentralID, invoice.IntentID} {
		out, err := service.OpenPaymentSession(context.Background(), merchant, PaymentSessionInput{InvoiceID: alias, SourceOrder: "shop-order-100"})
		if err != nil {
			t.Fatal(err)
		}
		if original.ID == "" {
			original = out
		} else if !reflect.DeepEqual(out, original) {
			t.Fatal("alias created a different session")
		}
	}
	if original.ID != invoice.IntentID || original.DeepLink != "ynxpay://invoice/"+invoice.ID || original.Status != "awaiting_wallet" || original.Invoice.Amount != 100 || original.Invoice.Settlement != nil {
		t.Fatal("session lost original terms or claimed a payment")
	}
	payload, err := base64.RawStdEncoding.DecodeString(original.SignedPayload)
	if err != nil {
		t.Fatal(err)
	}
	public, _ := hex.DecodeString(merchant.InvoiceSigningPublicKey)
	signature, _ := hex.DecodeString(original.Signature)
	if !ed25519.Verify(public, payload, signature) {
		t.Fatal("order session descriptor signature invalid")
	}
	if ed25519.Verify(public, []byte(strings.Replace(string(payload), "shop-order-100", "shop-order-001", 1)), signature) {
		t.Fatal("source order could be changed without invalidating signature")
	}
	if _, err = service.OpenPaymentSession(context.Background(), merchant, PaymentSessionInput{InvoiceID: invoice.ID, SourceOrder: "another-order-100"}); err == nil {
		t.Fatal("one invoice bound to two source orders")
	}
	reopened, err := OpenStore(path, service.key)
	if err != nil {
		t.Fatal(err)
	}
	service.store = reopened
	read, err := service.PaymentSession(context.Background(), merchant, "shop-order-100")
	if err != nil || !reflect.DeepEqual(read, original) {
		t.Fatalf("cold read did not recover original order/session: %v", err)
	}
	if _, err = service.PaymentSession(context.Background(), merchant, "missing-order"); err == nil {
		t.Fatal("missing original session invented")
	}
	if pay.intentCalls != 1 || pay.invoiceCalls != 1 {
		t.Fatal("session read or alias replay created another remote intent")
	}
	now = now.Add(time.Hour)
	read, err = service.PaymentSession(context.Background(), merchant, "shop-order-100")
	if err != nil || read.Status != "expired" {
		t.Fatalf("expired session history unreadable %v", err)
	}
}

func TestPaymentSessionHTTPRecoveryAndMerchantIsolation(t *testing.T) {
	service, merchant, verifier, server := merchantBusinessQA(t)
	pay := service.pay.(*fakePay)
	pay.invoice.Merchant, pay.invoice.PayoutAddress, pay.invoice.Amount = merchant.CentralMerchantID, merchant.PayoutAddress, 100
	carrier := merchantQASession(t, server, merchant, "")
	registered := merchantQARequest(server, "POST", "/v1/merchant/invoices", `{"amount":100,"expiresInMinutes":30,"idempotencyKey":"http-session-register"}`, carrier.Token, "")
	var invoice Invoice
	if registered.Code != 201 || json.Unmarshal(registered.Body.Bytes(), &invoice) != nil {
		t.Fatal(registered.Code, registered.Body)
	}
	body := `{"invoiceId":"` + invoice.CentralID + `","sourceOrder":"http-order-100"}`
	w := merchantQARequest(server, "POST", "/v1/merchant/payment-sessions", body, carrier.Token, "")
	if w.Code != 201 {
		t.Fatal(w.Code, w.Body)
	}
	var original PaymentSession
	if err := json.Unmarshal(w.Body.Bytes(), &original); err != nil {
		t.Fatal(err)
	}
	reopened, err := OpenStore(service.store.path, service.key)
	if err != nil {
		t.Fatal(err)
	}
	service.store = reopened
	server = newMerchantBusinessServer(service, verifier)
	w = merchantQARequest(server, "GET", "/v1/merchant/payment-sessions/http-order-100", "", carrier.Token, "")
	var read PaymentSession
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &read) != nil || !reflect.DeepEqual(read, original) {
		t.Fatalf("HTTP original session read %d %s", w.Code, w.Body)
	}
	forged := merchant
	forged.ID = "different-merchant"
	if _, err = service.PaymentSession(context.Background(), forged, "http-order-100"); err == nil {
		t.Fatal("wrong merchant read session")
	}
	verifier.active.Store(false)
	w = merchantQARequest(server, "GET", "/v1/merchant/payment-sessions/http-order-100", "", carrier.Token, "")
	if w.Code != 401 || strings.Contains(w.Body.String(), "http-order-100") {
		t.Fatal("revoked authority read order session", w.Code, w.Body)
	}
}

func TestOpenPaymentSessionConcurrentAndTamperedInvoice(t *testing.T) {
	now := time.Date(2026, 10, 31, 1, 0, 0, 0, time.UTC)
	pay := &fakePay{}
	service, _ := testService(t, pay, func() time.Time { return now })
	merchant, _ := onboard(t, service)
	pay.invoice.Merchant, pay.invoice.PayoutAddress, pay.invoice.Amount = merchant.CentralMerchantID, merchant.PayoutAddress, 100
	invoice, err := service.CreateInvoice(context.Background(), merchant, InvoiceInput{Amount: 100, ExpiresInMinutes: 30, IdempotencyKey: "concurrent-session-register"})
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	results := make(chan error, 8)
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := service.OpenPaymentSession(context.Background(), merchant, PaymentSessionInput{InvoiceID: invoice.ID, SourceOrder: "same-source-order"})
			results <- err
		}()
	}
	wg.Wait()
	close(results)
	for err := range results {
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := service.store.Update(func(data *Snapshot) error {
		v := data.Invoices[invoice.ID]
		v.Amount = 1
		data.Invoices[v.ID] = v
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := service.PaymentSession(context.Background(), merchant, "same-source-order"); err == nil {
		t.Fatal("tampered invoice obtained a new session signature")
	}
}

func TestPaymentReviewRejectsPrincipalFeeOverflow(t *testing.T) {
	err := validatePaymentIntent(SignedPaymentIntent{}, Invoice{Amount: math.MaxInt64, Fee: 1}, WalletSession{}, time.Now())
	if err == nil || !strings.Contains(err.Error(), "integer units") {
		t.Fatal("principal plus fee overflow not rejected", err)
	}
}

func TestOpenPaymentSessionRejectsHistoricalInvalidAliases(t *testing.T) {
	now := time.Date(2026, 10, 31, 1, 0, 0, 0, time.UTC)
	for _, field := range []string{"intent", "central"} {
		t.Run(field, func(t *testing.T) {
			pay := &fakePay{}
			service, _ := testService(t, pay, func() time.Time { return now })
			merchant, _ := onboard(t, service)
			pay.invoice.Merchant, pay.invoice.PayoutAddress, pay.invoice.Amount = merchant.CentralMerchantID, merchant.PayoutAddress, 100
			invoice, err := service.CreateInvoice(context.Background(), merchant, InvoiceInput{Amount: 100, ExpiresInMinutes: 30, IdempotencyKey: "historical-invalid-alias"})
			if err != nil {
				t.Fatal(err)
			}
			if field == "intent" {
				invoice.IntentID = ""
			} else {
				invoice.CentralID = ""
			}
			text, err := service.open(merchant.InvoiceSigningPrivateCipher)
			if err != nil {
				t.Fatal(err)
			}
			private, err := base64.RawStdEncoding.DecodeString(text)
			if err != nil {
				t.Fatal(err)
			}
			invoice.Signature = hex.EncodeToString(ed25519.Sign(ed25519.PrivateKey(private), invoiceSigningMaterial(invoice)))
			clear(private)
			if err = service.store.Update(func(data *Snapshot) error { data.Invoices[invoice.ID] = invoice; return nil }); err != nil {
				t.Fatal(err)
			}
			if _, err = service.OpenPaymentSession(context.Background(), merchant, PaymentSessionInput{InvoiceID: invoice.ID, SourceOrder: "historical-order"}); err == nil {
				t.Fatal("historical unbound terms activated a session")
			}
			read, err := service.Invoice(context.Background(), invoice.ID)
			if err != nil || read.ID != invoice.ID {
				t.Fatal("historical invoice was removed from read path", err)
			}
		})
	}
}

func TestVerifyPaymentSessionRequiresTrustedKeyAndExactOuterFields(t *testing.T) {
	now := time.Date(2026, 10, 31, 1, 0, 0, 0, time.UTC)
	pay := &fakePay{}
	s, _ := testService(t, pay, func() time.Time { return now })
	m, _ := onboard(t, s)
	pay.invoice.Merchant, pay.invoice.PayoutAddress, pay.invoice.Amount = m.CentralMerchantID, m.PayoutAddress, 100
	invoice, err := s.CreateInvoice(context.Background(), m, InvoiceInput{Amount: 100, ExpiresInMinutes: 30, IdempotencyKey: "consumer-verifier-invoice"})
	if err != nil {
		t.Fatal(err)
	}
	session, err := s.OpenPaymentSession(context.Background(), m, PaymentSessionInput{InvoiceID: invoice.ID, SourceOrder: "original-shop-order"})
	if err != nil {
		t.Fatal(err)
	}
	public, _ := hex.DecodeString(m.InvoiceSigningPublicKey)
	if err = VerifyPaymentSession(session, m.ID, public); err != nil {
		t.Fatal(err)
	}
	mutations := []func(*PaymentSession){func(v *PaymentSession) { v.SourceOrder = "another-order" }, func(v *PaymentSession) { v.ID = "another-intent" }, func(v *PaymentSession) { v.Invoice.Amount = 1 }, func(v *PaymentSession) { v.Status = "committed" }, func(v *PaymentSession) { v.DeepLink = "ynxpay://invoice/other" }, func(v *PaymentSession) { v.InvoiceAuthority = "v5" }}
	for _, mutate := range mutations {
		changed := session
		mutate(&changed)
		if VerifyPaymentSession(changed, m.ID, public) == nil {
			t.Fatal("outer field mutation accepted")
		}
	}
	if VerifyPaymentSession(session, "another-merchant", public) == nil || VerifyPaymentSession(session, m.ID, make([]byte, 32)) == nil || VerifyPaymentSession(session, m.ID, nil) == nil {
		t.Fatal("untrusted merchant/key accepted")
	}
}
