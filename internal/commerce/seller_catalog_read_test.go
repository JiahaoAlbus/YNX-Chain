package commerce

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestSellerCatalogBodyBoundReadChecksStoreAndRole(t *testing.T) {
	s, err := Open("")
	if err != nil {
		t.Fatal(err)
	}
	_, owner := actor(t, 210)
	_, foreign := actor(t, 211)
	st, product := setupCatalog(t, s, owner, 2)
	other, _ := setupCatalog(t, s, foreign, 2)
	read := func(account, role, id, nonce string) *struct {
		code int
		body string
	} { body, _ := json.Marshal(map[string]string{"StoreID": id}); w := businessHTTPRequest(NewServer(s, ServerConfig{businessV2: controlledBusinessVerifier{account: account, role: role}}), "POST", "/api/seller/products/read", strings.Repeat(nonce, 43), string(body)); return &struct {
		code int
		body string
	}{w.Code, w.Body.String()} }
	valid := read(owner, "seller", st.ID, "a")
	var payload struct {
		StoreID   string
		Products  []Product `json:"products"`
		QueryOnly bool
	}
	if valid.code != 200 || json.Unmarshal([]byte(valid.body), &payload) != nil || payload.StoreID != st.ID || !payload.QueryOnly || len(payload.Products) != 1 || payload.Products[0].ID != product.ID {
		t.Fatalf("owned read %d %s", valid.code, valid.body)
	}
	if denied := read(owner, "seller", other.ID, "b"); denied.code != 403 {
		t.Fatalf("foreign store: %d %s", denied.code, denied.body)
	}
	if denied := read(owner, "buyer", st.ID, "c"); denied.code != 403 {
		t.Fatalf("buyer role: %d %s", denied.code, denied.body)
	}
	if invalid := read(owner, "seller", "../invalid", "d"); invalid.code != 400 {
		t.Fatalf("invalid store: %d %s", invalid.code, invalid.body)
	}
}
