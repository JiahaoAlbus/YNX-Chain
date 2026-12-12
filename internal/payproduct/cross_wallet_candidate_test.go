package payproduct

import (
 "os"
 "context"
 "encoding/json"
 "testing"
 "time"
 "github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)
func TestCrossWalletCandidateInvoice(t *testing.T) {
 s, merchant, _, server := merchantBusinessQA(t)
 zone := time.FixedZone("isolated-plus-eight", 8*60*60)
 s.now = func() time.Time { return time.Now().In(zone) }
 p := s.pay.(*fakePay)
 p.invoice = chain.Invoice{Merchant: merchant.CentralMerchantID, PayoutAddress: merchant.PayoutAddress, Amount: 100}
 carrier := merchantQASession(t, server, merchant, "")
 w := merchantQARequest(server, "POST", "/v1/merchant/invoices", `{"amount":100,"expiresInMinutes":30,"idempotencyKey":"cross-wallet-candidate"}`, carrier.Token, "")
 if w.Code != 201 { t.Fatalf("invoice failed %d", w.Code) }
 if err := os.WriteFile("/tmp/pay-wallet-candidate-91f35-invoice.json", w.Body.Bytes(), 0600); err != nil { t.Fatal(err) }
}

func TestCrossWalletOriginalSessionLink(t *testing.T) {
 s, merchant, _, server := merchantBusinessQA(t)
 p := s.pay.(*fakePay)
 p.invoice = chain.Invoice{Merchant: merchant.CentralMerchantID, PayoutAddress: merchant.PayoutAddress, Amount: 100}
 carrier := merchantQASession(t, server, merchant, "")
 w := merchantQARequest(server, "POST", "/v1/merchant/invoices", `{"amount":100,"expiresInMinutes":30,"idempotencyKey":"wallet-link-original"}`, carrier.Token, "")
 var invoice Invoice
 if w.Code != 201 || json.Unmarshal(w.Body.Bytes(), &invoice) != nil { t.Fatalf("invoice failed %d", w.Code) }
 result, err := s.OpenPaymentSession(context.Background(), merchant, PaymentSessionInput{InvoiceID:invoice.ID,SourceOrder:"wallet-link-order"})
 if err != nil { t.Fatal(err) }
 raw, err := json.Marshal(result); if err != nil { t.Fatal(err) }
 if err = os.WriteFile("/tmp/pay-wallet-b095-original-session.json", raw, 0600); err != nil { t.Fatal(err) }
}
