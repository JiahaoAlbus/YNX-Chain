package commerce

import (
	"bytes"
	"encoding/json"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
)

func TestBuyerOrderReviewTokenFencesOriginalTransitionAndColdLookup(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	_, seller := actor(t, 1)
	_, buyer := actor(t, 2)
	shop, product := setupCatalog(t, s, seller, 4)
	order, err := s.CreateOrder(buyer, orderInput(shop, product, "review-token-create"))
	if err != nil {
		t.Fatal(err)
	}
	server := NewServer(s, ServerConfig{businessV2: controlledBusinessVerifier{account: buyer, role: "buyer"}})
	detail := func(nonce string) map[string]any {
		t.Helper()
		w := businessHTTPRequest(server, http.MethodGet, "/api/orders/"+order.ID, nonce, "")
		if w.Code != 200 {
			t.Fatalf("read %d %s", w.Code, w.Body.String())
		}
		var value map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &value); err != nil {
			t.Fatal(err)
		}
		return value
	}
	first := detail(strings.Repeat("a", 43))
	token, _ := first["ReviewToken"].(string)
	if !validBuyerOrderReviewToken(token) {
		t.Fatalf("bad token %q", token)
	}
	list := businessHTTPRequest(server, http.MethodGet, "/api/orders", strings.Repeat("b", 43), "")
	var rows struct {
		Orders []struct{ ID, ReviewToken string }
	}
	if list.Code != 200 || json.Unmarshal(list.Body.Bytes(), &rows) != nil || len(rows.Orders) != 1 || rows.Orders[0].ReviewToken != token {
		t.Fatalf("list/detail token mismatch %d %s", list.Code, list.Body.String())
	}
	sellerServer := NewServer(s, ServerConfig{businessV2: controlledBusinessVerifier{account: seller, role: "seller"}})
	sellerRead := businessHTTPRequest(sellerServer, http.MethodGet, "/api/seller/orders/"+order.ID, strings.Repeat("s", 43), "")
	if sellerRead.Code != http.StatusOK || strings.Contains(sellerRead.Body.String(), "ReviewToken") {
		t.Fatalf("buyer token leaked to seller response: %d", sellerRead.Code)
	}
	// A concurrent actor can change the order after the read but before POST.
	// Keep its status unchanged to ensure transition legality alone cannot mask it.
	s.mu.Lock()
	changed := s.s.Orders[order.ID]
	changed.Address.Line1 = "later authorized edit"
	s.s.Orders[order.ID] = changed
	err = s.persistLocked()
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	body := orderTransitionInput{Action: "cancelled", IdempotencyKey: "original-reviewed-cancel", ExpectedOrderToken: token}
	raw, _ := json.Marshal(body)
	before := transitionDomainSnapshot(t, s)
	w := businessHTTPRequest(server, http.MethodPost, "/api/orders/"+order.ID+"/transition", strings.Repeat("c", 43), string(raw))
	if w.Code != http.StatusConflict || !strings.Contains(w.Body.String(), `"code":"ORDER_REVIEW_CHANGED"`) || !bytes.Equal(before, transitionDomainSnapshot(t, s)) {
		t.Fatalf("stale token changed order: %d %s", w.Code, w.Body.String())
	}
	cold, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	recovered, err := cold.Order(buyer, "buyer", order.ID)
	if err != nil || recovered.Status != "payment_pending" || recovered.Address.Line1 != "later authorized edit" {
		t.Fatal("stale action changed cold original", err)
	}
	updated := detail(strings.Repeat("d", 43))
	fresh, _ := updated["ReviewToken"].(string)
	if fresh == token || !validBuyerOrderReviewToken(fresh) {
		t.Fatal("changed order token did not change")
	}
	body.ExpectedOrderToken = fresh
	raw, _ = json.Marshal(body)
	w = businessHTTPRequest(server, http.MethodPost, "/api/orders/"+order.ID+"/transition", strings.Repeat("e", 43), string(raw))
	if w.Code != 200 {
		t.Fatalf("fresh action %d %s", w.Code, w.Body.String())
	}
	w = businessHTTPRequest(server, http.MethodPost, "/api/orders/"+order.ID+"/transition-intent-lookup", strings.Repeat("f", 43), string(raw))
	if w.Code != 200 {
		t.Fatalf("original lookup %d %s", w.Code, w.Body.String())
	}
	body.ExpectedOrderToken = token
	raw, _ = json.Marshal(body)
	w = businessHTTPRequest(server, http.MethodPost, "/api/orders/"+order.ID+"/transition", strings.Repeat("h", 43), string(raw))
	if w.Code != http.StatusConflict || strings.Contains(w.Body.String(), "ORDER_REVIEW_CHANGED") {
		t.Fatalf("different original was misclassified as safe review rejection: %d %s", w.Code, w.Body.String())
	}
	w = businessHTTPRequest(server, http.MethodPost, "/api/orders/"+order.ID+"/transition-intent-lookup", strings.Repeat("g", 43), string(raw))
	if w.Code != http.StatusConflict {
		t.Fatalf("wrong original token lookup %d", w.Code)
	}
}
