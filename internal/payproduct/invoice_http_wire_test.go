package payproduct

import (
	"bytes"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

func TestMerchantInvoiceHTTPExposesSignedZeroTip(t *testing.T) {
	s, merchant, _, server := merchantBusinessQA(t)
	zone := time.FixedZone("isolated-plus-eight", 8*60*60)
	s.now = func() time.Time { return time.Now().In(zone) }
	provider := s.pay.(*fakePay)
	provider.invoice = chain.Invoice{Merchant: merchant.CentralMerchantID, PayoutAddress: merchant.PayoutAddress, Amount: 100}
	carrier := merchantQASession(t, server, merchant, "")
	w := merchantQARequest(server, "POST", "/v1/merchant/invoices", `{"amount":100,"expiresInMinutes":30,"idempotencyKey":"original-zero-tip"}`, carrier.Token, "")
	var fields map[string]json.RawMessage
	if w.Code != 201 || json.Unmarshal(w.Body.Bytes(), &fields) != nil || string(fields["tipAmount"]) != "0" {
		t.Fatalf("merchant invoice HTTP: %d %s", w.Code, w.Body)
	}
	var invoice Invoice
	if err := json.Unmarshal(w.Body.Bytes(), &invoice); err != nil {
		t.Fatal(err)
	}
	key, _ := hex.DecodeString(merchant.InvoiceSigningPublicKey)
	sig, _ := hex.DecodeString(invoice.Signature)
	if !ed25519.Verify(key, invoiceSigningMaterial(invoice), sig) {
		t.Fatal("merchant response signature changed")
	}
	var times struct {
		CreatedAt string `json:"createdAt"`
		ExpiresAt string `json:"expiresAt"`
		Fee       struct {
			AsOf string `json:"asOf"`
		} `json:"feeBreakdown"`
	}
	if json.Unmarshal(w.Body.Bytes(), &times) != nil || !strings.HasSuffix(times.CreatedAt, "Z") || !strings.HasSuffix(times.ExpiresAt, "Z") || !strings.HasSuffix(times.Fee.AsOf, "Z") {
		t.Fatalf("merchant signed timestamps not UTC: %s", w.Body)
	}
	if err := s.store.View(func(data Snapshot) error {
		stored, err := json.Marshal(data.Invoices[invoice.ID])
		if err != nil || bytes.Contains(stored, []byte(`"tipAmount"`)) {
			t.Fatal("HTTP projection changed persisted invoice wire")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestInvoiceHTTPUTCSettlementDoesNotMutateOriginal(t *testing.T) {
	zone := time.FixedZone("isolated-plus-eight", 8*60*60)
	at := time.Date(2026, 11, 29, 10, 0, 0, 0, zone)
	settlement := &SettlementEvidence{CommittedAt: at, SourceAsOf: at}
	invoice := Invoice{Version: 3, CreatedAt: at, ExpiresAt: at.Add(time.Hour), FeeBreakdown: FeeBreakdown{AsOf: at}, Settlement: settlement}
	w := httptest.NewRecorder()
	respond(w, 200, invoice, nil)
	var wire struct {
		CreatedAt  string `json:"createdAt"`
		Settlement struct {
			CommittedAt string `json:"committedAt"`
			SourceAsOf  string `json:"sourceAsOf"`
		} `json:"settlement"`
	}
	if json.Unmarshal(w.Body.Bytes(), &wire) != nil || !strings.HasSuffix(wire.CreatedAt, "Z") || !strings.HasSuffix(wire.Settlement.CommittedAt, "Z") || !strings.HasSuffix(wire.Settlement.SourceAsOf, "Z") {
		t.Fatalf("settlement timestamps not UTC: %s", w.Body)
	}
	if invoice.Settlement != settlement || invoice.Settlement.CommittedAt.Location() != zone || invoice.CreatedAt.Location() != zone {
		t.Fatal("response projection modified original")
	}
}

func TestInvoiceHTTPExplicitZeroTipDoesNotChangeStoredInvoice(t *testing.T) {
	s, merchant, invoice, _ := settlementClaimFixture(t)
	before, err := json.Marshal(invoice)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(before, []byte(`"tipAmount"`)) {
		t.Fatal("test requires original omitted zero tip")
	}
	server := NewServer(s)
	w := httptest.NewRecorder()
	server.Handler().ServeHTTP(w, httptest.NewRequest("GET", "/v1/invoices/"+invoice.ID, nil))
	var fields map[string]json.RawMessage
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &fields) != nil || string(fields["tipAmount"]) != "0" {
		t.Fatalf("zero tip HTTP: %d %s", w.Code, w.Body)
	}
	var read Invoice
	if err := json.Unmarshal(w.Body.Bytes(), &read); err != nil {
		t.Fatal(err)
	}
	key, _ := hex.DecodeString(merchant.InvoiceSigningPublicKey)
	sig, _ := hex.DecodeString(read.Signature)
	if !ed25519.Verify(key, invoiceSigningMaterial(read), sig) {
		t.Fatal("HTTP projection changed original invoice signature")
	}
	if err := s.store.View(func(data Snapshot) error {
		after, err := json.Marshal(data.Invoices[invoice.ID])
		if err != nil || !bytes.Equal(after, before) {
			t.Fatal("HTTP projection changed original stored invoice")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestInvoiceHTTPZeroTipProjectionKeepsOldVersionsAndNonzero(t *testing.T) {
	for _, tc := range []struct {
		version  int
		tip      int64
		expected string
	}{{1, 0, ""}, {2, 0, ""}, {3, 0, "0"}, {4, 0, "0"}, {5, 0, "0"}, {3, 2, "2"}} {
		w := httptest.NewRecorder()
		respond(w, 200, Invoice{Version: tc.version, TipAmount: tc.tip}, nil)
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(w.Body.Bytes(), &fields); err != nil || string(fields["tipAmount"]) != tc.expected {
			t.Fatalf("v%d tip %d: %s %v", tc.version, tc.tip, w.Body, err)
		}
	}
}
