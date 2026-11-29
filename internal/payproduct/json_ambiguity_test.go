package payproduct

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStrictJSONRejectsAmbiguityWithoutChangingMapSemantics(t *testing.T) {
	type inner struct {
		InvoiceID string `json:"invoiceId"`
	}
	type request struct {
		Items  []inner           `json:"items"`
		Labels map[string]string `json:"labels"`
	}
	for _, raw := range []string{
		`{"items":[{"invoiceId":"a","invoiceId":"b"}]}`,
		`{"items":[{"invoiceId":"a","invoice\u0049d":"b"}]}`,
		`{"items":[{"invoiceId":"a","InvoiceID":"b"}]}`,
		`{"labels":{"x":"a","\u0078":"b"}}`,
		`{"items":[]} {}`,
	} {
		var v request
		if err := strictJSON([]byte(raw), &v); err == nil {
			t.Fatalf("accepted ambiguous JSON %s", raw)
		}
	}
	var valid request
	if err := strictJSON([]byte(`{"items":[{"InvoiceID":"original"}],"labels":{"x":"one","X":"two"}}`), &valid); err != nil || valid.Items[0].InvoiceID != "original" || len(valid.Labels) != 2 {
		t.Fatalf("changed legal field/map compatibility: %+v %v", valid, err)
	}
	var deep any
	if err := strictJSON([]byte(strings.Repeat("[", 66)+"0"+strings.Repeat("]", 66)), &deep); err == nil {
		t.Fatal("accepted excessive nesting")
	}
}

func TestStrictJSONRejectsAmbiguousEmbeddedOriginal(t *testing.T) {
	// The real native operation embeds its original transaction fields.
	type Original struct {
		InvoiceID string `json:"invoiceId"`
	}
	type Operation struct {
		Original
		Kind string `json:"kind"`
	}
	var value Operation
	if err := strictJSON([]byte(`{"invoiceId":"one","InvoiceID":"two","kind":"payment"}`), &value); err == nil {
		t.Fatal("embedded original alias accepted")
	}
	if err := strictJSON([]byte(`{"invoiceId":"one","kind":"payment"}`), &value); err != nil || value.InvoiceID != "one" {
		t.Fatalf("original rejected: %+v %v", value, err)
	}
}

func TestMerchantInvoiceHTTPRejectsConflictingAmountBeforeProvider(t *testing.T) {
	s, merchant, _, server := merchantBusinessQA(t)
	provider := s.pay.(*fakePay)
	carrier := merchantQASession(t, server, merchant, "")
	for _, body := range []string{
		`{"amount":100,"amount":1,"expiresInMinutes":30,"idempotencyKey":"original-duplicate"}`,
		`{"amount":100,"\u0061mount":1,"expiresInMinutes":30,"idempotencyKey":"original-escaped"}`,
		`{"amount":100,"Amount":1,"expiresInMinutes":30,"idempotencyKey":"original-alias"}`,
	} {
		w := merchantQARequest(server, "POST", "/v1/merchant/invoices", body, carrier.Token, "")
		if w.Code != 400 || provider.invoiceCalls != 0 || provider.intentCalls != 0 {
			t.Fatalf("ambiguous invoice reached provider: %d %s", w.Code, w.Body)
		}
	}
}

func TestAmbiguousHistoricalStoreIsRetained(t *testing.T) {
	path := filepath.Join(t.TempDir(), "original.json")
	key := bytes.Repeat([]byte{7}, 32)
	raw := []byte(`{"version":1,"Version":1,"payload":{},"mac":"original"}`)
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := OpenStore(path, key); err == nil {
		t.Fatal("ambiguous historical store accepted")
	}
	after, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(after, raw) {
		t.Fatalf("original store changed: %v", err)
	}
}

func TestAuthenticatedAmbiguousHistoricalPayloadIsRetained(t *testing.T) {
	path := filepath.Join(t.TempDir(), "original.json")
	key := bytes.Repeat([]byte{9}, 32)
	for _, payload := range []string{
		`{"version":1,"invoices":{"original":{"id":"one","id":"two"}}}`,
		`{"version":1,"invoices":{"original":{"id":"one","ID":"two"}}}`,
	} {
		macStore := &Store{integrityKey: key}
		raw, err := json.Marshal(diskEnvelope{Version: 1, Payload: []byte(payload), MAC: macStore.mac([]byte(payload))})
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(path, raw, 0600); err != nil {
			t.Fatal(err)
		}
		if _, err = OpenStore(path, key); err == nil {
			t.Fatal("authenticated ambiguous historical payload accepted")
		}
		after, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(after, raw) {
			t.Fatalf("original authenticated store changed: %v", err)
		}
	}
}
