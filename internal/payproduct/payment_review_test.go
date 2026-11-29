package payproduct

import (
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestPaymentReviewHTTPShowsSignedTermsButNeverInventsApproval(t *testing.T) {
	s, m, invoice, _ := settlementClaimFixture(t)
	request := httptest.NewRequest(http.MethodGet, "/v1/invoices/"+invoice.ID+"/review", nil)
	response := httptest.NewRecorder()
	NewServer(s).Handler().ServeHTTP(response, request)
	var review PaymentReview
	if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &review) != nil || review.Principal != 100 || review.Fee != 1 || review.Total != 101 || review.Recipient != m.PayoutAddress || review.ApprovalAvailable || review.UnavailableReason == "" {
		t.Fatal("review lost signed terms or fabricated authority", response.Code, response.Body)
	}
	var wire struct {
		Invoice map[string]json.RawMessage `json:"invoice"`
	}
	if json.Unmarshal(response.Body.Bytes(), &wire) != nil || string(wire.Invoice["tipAmount"]) != "0" {
		t.Fatalf("review omitted signed zero tip: %s", response.Body)
	}
	key, _ := hex.DecodeString(m.InvoiceSigningPublicKey)
	signature, _ := hex.DecodeString(review.Invoice.Signature)
	if !ed25519.Verify(key, invoiceSigningMaterial(review.Invoice), signature) {
		t.Fatal("review changed the original invoice signature")
	}
	s.store.Update(func(data *Snapshot) error {
		v := data.Invoices[invoice.ID]
		v.ExpiresAt = s.now().Add(-time.Second)
		data.Invoices[v.ID] = v
		return nil
	})
	if _, err := s.ReviewPayment(context.Background(), invoice.ID); err == nil {
		t.Fatal("expired invoice issued a review")
	}
}
