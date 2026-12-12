package payproduct
import("net/http/httptest";"os";"testing")
func TestIsolatedPayWalletHTTP(t *testing.T){s,_,invoice,_:=settlementClaimFixture(t);w:=httptest.NewRecorder();NewServer(s).Handler().ServeHTTP(w,httptest.NewRequest("GET","/v1/invoices/"+invoice.ID,nil));if w.Code!=200{t.Fatal(w.Code,w.Body)};if err:=os.WriteFile(os.Getenv("PAY_HTTP_INVOICE_OUTPUT"),w.Body.Bytes(),0600);err!=nil{t.Fatal(err)}}
