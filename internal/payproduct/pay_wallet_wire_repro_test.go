package payproduct
import("encoding/json";"os";"testing")
func TestIsolatedPayWalletZeroTipWire(t *testing.T){ _,_,invoice,_:=settlementClaimFixture(t); raw,err:=json.Marshal(publicInvoice(invoice)); if err!=nil {t.Fatal(err)}; if err=os.WriteFile(os.Getenv("PAY_CROSS_INVOICE_OUTPUT"),raw,0600);err!=nil{t.Fatal(err)} }
