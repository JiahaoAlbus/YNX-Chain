package commerce

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestSellerAuditEntriesUseOriginalStoreAssociations(t *testing.T) {
	store, err := Open("")
	if err != nil {
		t.Fatal(err)
	}
	_, owner := actor(t, 201)
	store.s.Stores["store_a"] = StoreProfile{ID: "store_a"}
	store.s.Stores["store_b"] = StoreProfile{ID: "store_b"}
	store.s.SellerRoles["store_a"] = map[string]string{owner: SellerRoleOwner}
	store.s.SellerRoles["store_b"] = map[string]string{owner: SellerRoleOwner}
	store.s.Products["product_a"] = Product{ID: "product_a", StoreID: "store_a"}
	store.s.Orders["order_b"] = Order{ID: "order_b", StoreID: "store_b"}
	store.s.SellerInvitations["invite_b"] = SellerInvitation{ID: "invite_b", StoreID: "store_b"}
	store.s.Audits = []AuditEvent{
		{ID: "a", Actor: owner, ObjectType: "store", ObjectID: "store_a"},
		{ID: "b", Actor: owner, ObjectType: "product", ObjectID: "product_a"},
		{ID: "c", Actor: owner, ObjectType: "order", ObjectID: "order_b"},
		{ID: "d", Actor: owner, ObjectType: "invitation", ObjectID: "invite_b"},
		{ID: "e", Actor: owner, ObjectType: "product", ObjectID: "missing", Detail: "store_id=store_a"},
	}
	auth := testAuth{principals: map[string]Principal{"seller-audit-scope-token": sellerPrincipal(owner)}}
	server := httptest.NewServer(NewServer(store, ServerConfig{Auth: auth}).Handler())
	defer server.Close()
	var response struct{ Events []SellerAuditEntry }
	requestJSON(t, server.Client(), http.MethodGet, server.URL+"/api/seller/audit", "seller-audit-scope-token", nil, http.StatusOK, &response)
	want := map[string]string{"a": "store_a", "b": "store_a", "c": "store_b", "d": "store_b", "e": ""}
	if len(response.Events) != len(want) {
		t.Fatalf("events=%+v", response.Events)
	}
	for _, event := range response.Events {
		if got, ok := want[event.ID]; !ok || event.StoreID != got {
			t.Fatalf("unexpected association: %+v", event)
		}
	}
	if len(store.s.Audits) != len(want) {
		t.Fatal("original history changed")
	}
}
