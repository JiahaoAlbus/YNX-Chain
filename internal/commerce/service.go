package commerce

import (
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"net/url"
	"sort"
	"strings"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
)

type CreateStoreInput struct{ Name, Description, Policy, TrustURL, SettlementAccount, IdempotencyKey string }
type CreateProductInput struct {
	StoreID, Title, Description, Category, IdempotencyKey string
	Media                                                 []MediaAsset
	Variants                                              []Variant
}
type UpdateProductInput struct {
	Title, Description, Category, IdempotencyKey string
	Media                                        []MediaAsset
	Variants                                     []Variant
}
type InventoryInput struct {
	StoreID, ProductID, VariantID string
	Inventory                     int64
	IdempotencyKey                string
}
type OrderInput struct {
	StoreID        string
	Items          []CartItem
	Address        Address
	IdempotencyKey string
	CartRevision   *string `json:"CartRevision,omitempty"`
}

func (s *Store) CreateStore(actor string, in CreateStoreInput) (StoreProfile, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := validateStoreFields(in.Name, in.Description, in.Policy, in.TrustURL, in.SettlementAccount); err != nil {
		return StoreProfile{}, err
	}
	h, replay, err := s.idempotencyLocked(actor, "store.create", in.IdempotencyKey, in)
	if err != nil {
		return StoreProfile{}, err
	}
	if replay {
		v, ok := s.s.Stores[h]
		if !ok {
			return StoreProfile{}, ErrConflict
		}
		return v, nil
	}
	now := s.now()
	v := StoreProfile{ID: newID("store"), Owner: actor, Name: strings.TrimSpace(in.Name), Description: in.Description, Policy: in.Policy, TrustURL: in.TrustURL, SettlementAccount: in.SettlementAccount, Status: "onboarding", CreatedAt: now, UpdatedAt: now}
	s.s.Stores[v.ID] = v
	s.s.SellerRoles[v.ID] = map[string]string{actor: SellerRoleOwner}
	s.recordIdempotencyLocked(actor, "store.create", in.IdempotencyKey, h, v.ID)
	s.auditLocked(actor, "seller", "store_created", "store", v.ID, "onboarding", "publication requires explicit owner approval")
	if err := s.persistLocked(); err != nil {
		return StoreProfile{}, err
	}
	return v, nil
}

func (s *Store) sellerRoleLocked(storeID, actor string) (string, bool) {
	roles := s.s.SellerRoles[storeID]
	role, ok := roles[actor]
	if !ok {
		return "", false
	}
	canonical, valid := canonicalSellerRole(role)
	return canonical, valid
}
func (s *Store) requireSellerLocked(storeID, actor string, allowed ...string) error {
	role, ok := s.sellerRoleLocked(storeID, actor)
	if !ok {
		return ErrUnauthorized
	}
	for _, v := range allowed {
		if role == v {
			return nil
		}
	}
	return ErrUnauthorized
}

func (s *Store) requireSellerPermissionLocked(storeID, actor string, permission sellerPermission) error {
	role, ok := s.sellerRoleLocked(storeID, actor)
	if !ok || !sellerRoleAllows(role, permission) {
		return ErrUnauthorized
	}
	return nil
}

func (s *Store) ActivateStore(actor, id string) (StoreProfile, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v, ok := s.s.Stores[id]
	if !ok {
		return StoreProfile{}, ErrNotFound
	}
	if err := s.requireSellerLocked(id, actor, SellerRoleOwner); err != nil {
		return StoreProfile{}, err
	}
	if strings.TrimSpace(v.Policy) == "" {
		return StoreProfile{}, errors.New("seller policy required before activation")
	}
	v.Status = "active"
	v.UpdatedAt = s.now()
	s.s.Stores[id] = v
	s.auditLocked(actor, "seller", "store_activated", "store", id, "approved", "explicit owner action")
	if err := s.persistLocked(); err != nil {
		return StoreProfile{}, err
	}
	return cloneStoreProfile(v), nil
}

func (s *Store) CreateProduct(actor string, in CreateProductInput) (Product, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.requireSellerPermissionLocked(in.StoreID, actor, permissionCatalogWrite); err != nil {
		return Product{}, err
	}
	if strings.TrimSpace(in.Title) == "" || len(in.Title) > 160 || len(in.Description) > 5000 || len(in.Category) > 80 || len(in.Variants) == 0 || len(in.Variants) > 50 {
		return Product{}, errors.New("title and variants required")
	}
	if err := validateMedia(in.Media); err != nil {
		return Product{}, err
	}
	h, replay, err := s.idempotencyLocked(actor, "product.create", in.IdempotencyKey, in)
	if err != nil {
		return Product{}, err
	}
	if replay {
		return cloneProduct(s.s.Products[h]), nil
	}
	in.Variants = copyVariants(in.Variants)
	seenID, seenSKU := map[string]bool{}, map[string]bool{}
	for i := range in.Variants {
		v := &in.Variants[i]
		if v.ID == "" {
			v.ID = newID("variant")
		}
		if v.Name == "" || len(v.Name) > 120 || v.SKU == "" || len(v.SKU) > 80 || v.PriceYNXT <= 0 || v.Inventory < 0 || seenID[v.ID] || seenSKU[v.SKU] {
			return Product{}, errors.New("valid unique variant identity, name, SKU, price and inventory required")
		}
		if validateNativePrice(v.NativePrice) != nil || (v.ClearNativePrice && v.NativePrice != nil) {
			return Product{}, ErrInvalidState
		}
		seenID[v.ID], seenSKU[v.SKU] = true, true
		if v.Inventory != 0 {
			if err := s.requireSellerPermissionLocked(in.StoreID, actor, permissionInventoryWrite); err != nil {
				return Product{}, err
			}
		}
		v.Reserved = 0
		v.ClearNativePrice = false
	}
	now := s.now()
	p := Product{ID: newID("product"), StoreID: in.StoreID, Title: strings.TrimSpace(in.Title), Description: in.Description, Category: strings.TrimSpace(in.Category), Media: append([]MediaAsset(nil), in.Media...), Variants: in.Variants, Revision: 1, CreatedAt: now, UpdatedAt: now}
	p.EditHistory = append(p.EditHistory, productRevision(p, actor, "created", requestHash(in), now))
	s.s.Products[p.ID] = p
	s.recordIdempotencyLocked(actor, "product.create", in.IdempotencyKey, h, p.ID)
	s.auditLocked(actor, "seller", "catalog_draft_created", "product", p.ID, "draft", "not published")
	if err := s.persistLocked(); err != nil {
		return Product{}, err
	}
	return cloneProduct(p), nil
}

func (s *Store) UpdateProduct(actor, id string, in UpdateProductInput) (Product, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.s.Products[id]
	if !ok {
		return Product{}, ErrNotFound
	}
	if err := s.requireSellerPermissionLocked(p.StoreID, actor, permissionCatalogWrite); err != nil {
		return Product{}, err
	}
	if strings.TrimSpace(in.Title) == "" || len(in.Title) > 160 || len(in.Description) > 5000 || len(in.Category) > 80 || len(in.Variants) == 0 || len(in.Variants) > 50 {
		return Product{}, errors.New("title and variants required")
	}
	if err := validateMedia(in.Media); err != nil {
		return Product{}, err
	}
	h, replay, err := s.idempotencyLocked(actor, "product.update."+id, in.IdempotencyKey, in)
	if err != nil {
		return Product{}, err
	}
	if replay {
		return cloneProduct(s.s.Products[h]), nil
	}
	in.Variants = copyVariants(in.Variants)
	byID := map[string]Variant{}
	for _, current := range p.Variants {
		byID[current.ID] = current
	}
	seenID, seenSKU := map[string]bool{}, map[string]bool{}
	for i := range in.Variants {
		v := &in.Variants[i]
		if v.ID == "" {
			v.ID = newID("variant")
		}
		if v.Name == "" || len(v.Name) > 120 || v.SKU == "" || len(v.SKU) > 80 || v.PriceYNXT <= 0 || v.Inventory < 0 || seenID[v.ID] || seenSKU[v.SKU] {
			return Product{}, errors.New("valid unique variant identity, name, SKU, price and inventory required")
		}
		if validateNativePrice(v.NativePrice) != nil || (v.ClearNativePrice && v.NativePrice != nil) {
			return Product{}, ErrInvalidState
		}
		seenID[v.ID], seenSKU[v.SKU] = true, true
		if current, exists := byID[v.ID]; exists {
			if v.NativePrice == nil && !v.ClearNativePrice {
				v.NativePrice = copyNativePrice(current.NativePrice)
			}
			if v.Inventory != current.Inventory {
				if err := s.requireSellerPermissionLocked(p.StoreID, actor, permissionInventoryWrite); err != nil {
					return Product{}, err
				}
			}
			if v.Inventory < current.Reserved {
				return Product{}, ErrInventory
			}
			v.Reserved = current.Reserved
		} else {
			if v.Inventory != 0 {
				if err := s.requireSellerPermissionLocked(p.StoreID, actor, permissionInventoryWrite); err != nil {
					return Product{}, err
				}
			}
			v.Reserved = 0
		}
	}
	for i := range in.Variants {
		in.Variants[i].ClearNativePrice = false
	}
	for id, current := range byID {
		found := false
		for _, next := range in.Variants {
			found = found || next.ID == id
		}
		if !found && current.Reserved > 0 {
			return Product{}, fmt.Errorf("%w: reserved variant cannot be removed", ErrInventory)
		}
		if !found && current.Inventory > 0 {
			if err := s.requireSellerPermissionLocked(p.StoreID, actor, permissionInventoryWrite); err != nil {
				return Product{}, err
			}
		}
	}
	p.Title = strings.TrimSpace(in.Title)
	p.Description = in.Description
	p.Category = strings.TrimSpace(in.Category)
	p.Media = append([]MediaAsset(nil), in.Media...)
	p.Variants = in.Variants
	p.Revision++
	p.UpdatedAt = s.now()
	p.EditHistory = append(p.EditHistory, productRevision(p, actor, "updated", requestHash(in), p.UpdatedAt))
	s.s.Products[id] = p
	s.recordIdempotencyLocked(actor, "product.update."+id, in.IdempotencyKey, h, id)
	s.auditLocked(actor, "seller", "catalog_updated", "product", id, "approved", fmt.Sprintf("revision=%d", p.Revision))
	if err := s.persistLocked(); err != nil {
		return Product{}, err
	}
	return cloneProduct(p), nil
}

func (s *Store) PublishProduct(actor, id string) (Product, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.s.Products[id]
	if !ok {
		return Product{}, ErrNotFound
	}
	if err := s.requireSellerPermissionLocked(p.StoreID, actor, permissionCatalogWrite); err != nil {
		return Product{}, err
	}
	st := s.s.Stores[p.StoreID]
	if st.Status != "active" {
		return Product{}, errors.New("active store required")
	}
	if len(p.Media) == 0 {
		return Product{}, errors.New("at least one reviewed product image is required before publication")
	}
	p.Published = true
	p.Revision++
	p.UpdatedAt = s.now()
	p.EditHistory = append(p.EditHistory, productRevision(p, actor, "published", requestHash(id), p.UpdatedAt))
	s.s.Products[id] = p
	s.auditLocked(actor, "seller", "product_published", "product", id, "approved", "explicit seller action")
	if err := s.persistLocked(); err != nil {
		return Product{}, err
	}
	return cloneProduct(p), nil
}

func (s *Store) UnpublishProduct(actor, id string) (Product, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.s.Products[id]
	if !ok {
		return Product{}, ErrNotFound
	}
	if err := s.requireSellerPermissionLocked(p.StoreID, actor, permissionCatalogWrite); err != nil {
		return Product{}, err
	}
	if !p.Published {
		return cloneProduct(p), nil
	}
	p.Published = false
	p.Revision++
	p.UpdatedAt = s.now()
	p.EditHistory = append(p.EditHistory, productRevision(p, actor, "unpublished", requestHash(id), p.UpdatedAt))
	s.s.Products[id] = p
	s.auditLocked(actor, "seller", "product_unpublished", "product", id, "approved", fmt.Sprintf("revision=%d", p.Revision))
	if err := s.persistLocked(); err != nil {
		return Product{}, err
	}
	return cloneProduct(p), nil
}

func validateMedia(media []MediaAsset) error {
	if len(media) > 12 {
		return errors.New("product media exceeds 12 assets")
	}
	seen := map[string]bool{}
	for _, asset := range media {
		if asset.Kind != "image" || len(asset.URL) > 1000 || strings.TrimSpace(asset.AltText) == "" || len(asset.AltText) > 240 || seen[asset.URL] {
			return errors.New("product media requires unique HTTPS image URLs and bounded alt text")
		}
		parsed, err := url.Parse(asset.URL)
		if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil || parsed.Fragment != "" {
			return errors.New("product media URL must be absolute HTTPS without credentials or fragment")
		}
		seen[asset.URL] = true
	}
	return nil
}

func productRevision(p Product, actor, action, digest string, at time.Time) ProductRevision {
	return ProductRevision{Revision: p.Revision, Actor: actor, Action: action, RequestHash: digest, Title: p.Title, Description: p.Description, Category: p.Category, Media: append([]MediaAsset(nil), p.Media...), Variants: copyVariants(p.Variants), Published: p.Published, At: at}
}

func (s *Store) SetInventory(actor string, in InventoryInput) (result Product, resultErr error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p, ok := s.s.Products[in.ProductID]
	if !ok || p.StoreID != in.StoreID {
		return Product{}, ErrNotFound
	}
	if err := s.requireSellerPermissionLocked(in.StoreID, actor, permissionInventoryWrite); err != nil {
		return Product{}, err
	}
	if in.Inventory < 0 {
		return Product{}, errors.New("inventory cannot be negative")
	}
	h, replay, err := s.idempotencyLocked(actor, "inventory.set", in.IdempotencyKey, in)
	if err != nil {
		return Product{}, err
	}
	if replay {
		return cloneProduct(p), nil
	}
	before, err := cloneSnapshot(s.s)
	if err != nil {
		return Product{}, err
	}
	defer func() {
		if resultErr != nil {
			s.s = before
		}
	}()
	p = cloneProduct(p)
	found := false
	for i := range p.Variants {
		if p.Variants[i].ID == in.VariantID {
			if in.Inventory < p.Variants[i].Reserved {
				return Product{}, ErrInventory
			}
			p.Variants[i].Inventory = in.Inventory
			found = true
		}
	}
	if !found {
		return Product{}, ErrNotFound
	}
	p.Revision++
	p.UpdatedAt = s.now()
	s.s.Products[p.ID] = p
	s.recordIdempotencyLocked(actor, "inventory.set", in.IdempotencyKey, h, p.ID)
	s.auditLocked(actor, "seller", "inventory_set", "product", p.ID, "approved", fmt.Sprintf("available=%d", in.Inventory))
	if err := s.persistLocked(); err != nil {
		return Product{}, err
	}
	return cloneProduct(p), nil
}

func (s *Store) CreateOrder(actor string, in OrderInput) (result Order, resultErr error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(in.Items) == 0 || len(in.Items) > 50 {
		return Order{}, errors.New("one to fifty cart items required")
	}
	if in.Address.Recipient == "" || in.Address.Line1 == "" || in.Address.Country == "" || len(in.Address.Recipient) > 120 || len(in.Address.Line1) > 240 || len(in.Address.City) > 120 || len(in.Address.Region) > 120 || len(in.Address.PostalCode) > 40 || len(in.Address.Country) > 80 {
		return Order{}, errors.New("complete shipping address required")
	}
	h, replay, err := s.idempotencyLocked(actor, "order.create", in.IdempotencyKey, in)
	if err != nil {
		return Order{}, err
	}
	if replay {
		o, ok := s.s.Orders[h]
		if !ok {
			return Order{}, ErrConflict
		}
		if o.Buyer != actor {
			return Order{}, ErrUnauthorized
		}
		return cloneOrder(o), nil
	}
	if in.CartRevision != nil && (*in.CartRevision != s.s.Carts[actor].Revision || !sameCartItems(in.Items, s.s.Carts[actor].Items)) {
		return Order{}, ErrCartRevisionConflict
	}
	before, err := cloneSnapshot(s.s)
	if err != nil {
		return Order{}, err
	}
	defer func() {
		if resultErr != nil {
			s.s = before
		}
	}()
	if _, err := s.recoverExpiredLocked(in.StoreID); err != nil {
		return Order{}, err
	}
	lines := []OrderLine{}
	var total int64
	seen := map[string]bool{}
	for _, item := range in.Items {
		if item.Quantity <= 0 || item.Quantity > 20 {
			return Order{}, errors.New("quantity must be 1 to 20")
		}
		key := item.ProductID + "/" + item.VariantID
		if seen[key] {
			return Order{}, errors.New("duplicate cart line")
		}
		seen[key] = true
		p, ok := s.s.Products[item.ProductID]
		if !ok || !p.Published || p.StoreID != in.StoreID {
			return Order{}, ErrNotFound
		}
		matches := 0
		for _, v := range p.Variants {
			if v.ID == item.VariantID {
				matches++
			}
		}
		if matches > 1 {
			return Order{}, errors.New("ambiguous product variant")
		}
		found := false
		for _, v := range p.Variants {
			if v.ID == item.VariantID {
				if v.PriceYNXT <= 0 || v.Inventory < 0 || v.Reserved < 0 || v.Reserved > v.Inventory {
					return Order{}, errors.New("invalid product variant")
				}
				if v.Inventory-v.Reserved < item.Quantity {
					return Order{}, ErrInventory
				}
				if v.PriceYNXT > 0 && item.Quantity > (1<<62)/v.PriceYNXT {
					return Order{}, errors.New("order total overflow")
				}
				lineTotal := v.PriceYNXT * item.Quantity
				if lineTotal > math.MaxInt64-total {
					return Order{}, errors.New("order total overflow")
				}
				total += lineTotal
				line := OrderLine{ProductID: p.ID, VariantID: v.ID, Title: p.Title, VariantName: v.Name, Quantity: item.Quantity, UnitPriceYNXT: v.PriceYNXT}
				if v.NativePrice != nil {
					line.NativePrice = &NativeOrderLinePriceDATA{NativePriceDATA: *v.NativePrice, ApprovalRef: nativeVariantApproval(p, v)}
				}
				lines = append(lines, line)
				found = true
			}
		}
		if !found {
			return Order{}, ErrNotFound
		}
	}
	for _, line := range lines {
		p := cloneProduct(s.s.Products[line.ProductID])
		for i := range p.Variants {
			if p.Variants[i].ID == line.VariantID {
				p.Variants[i].Reserved += line.Quantity
			}
		}
		p.Revision++
		s.s.Products[p.ID] = p
	}
	now := s.now()
	o := Order{ID: newID("order"), Buyer: actor, StoreID: in.StoreID, Status: "payment_pending", Currency: NativeSymbol, Lines: lines, Address: in.Address, SubtotalYNXT: total, TotalYNXT: total, TaxStatus: "unavailable_no_tax_service", LogisticsStatus: "unavailable_no_logistics_provider", RefundStatus: "not_requested", TrustStatus: "not_requested", ReservationExpiresAt: now.Add(30 * time.Minute), CreatedAt: now, UpdatedAt: now}
	quote, quoteErr := s.captureNativeOrderPriceLocked(o, h)
	if quoteErr == nil {
		o.NativePrice = quote
	} else if quoteErr != ErrUnavailable {
		return Order{}, quoteErr
	}
	if in.CartRevision != nil {
		c := Cart{Buyer: actor, Revision: newID("cart"), Items: []CartItem{}, UpdatedAt: now}
		s.s.Carts[actor] = c
		o.CartConsumption = &CartConsumption{PreviousRevision: *in.CartRevision, Revision: c.Revision}
	}
	s.orderEventLocked(&o, actor, "buyer", "order_created", "payment_pending", "inventory reserved; authoritative Pay evidence required")
	s.s.Orders[o.ID] = o
	s.recordIdempotencyLocked(actor, "order.create", in.IdempotencyKey, h, o.ID)
	s.auditLocked(actor, "buyer", "order_created", "order", o.ID, "payment_pending", "inventory reserved; Pay invoice handoff required")
	if err := s.persistLocked(); err != nil {
		return Order{}, err
	}
	return cloneOrder(o), nil
}

func (s *Store) BindInvoice(actor, orderID string, handoff PayInvoiceHandoff) (Order, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	o, ok := s.s.Orders[orderID]
	if !ok {
		return Order{}, ErrNotFound
	}
	if o.Buyer != actor {
		return Order{}, ErrUnauthorized
	}
	if o.Status != "payment_pending" || !invoiceRecoveryID.MatchString(handoff.InvoiceID) || !invoiceRecoveryID.MatchString(handoff.IntentID) || handoff.Merchant == "" || handoff.PayoutAddress == "" {
		return Order{}, ErrInvalidState
	}
	hasBinding := hasInvoiceBinding(o)
	if hasBinding && (o.InvoiceID != handoff.InvoiceID || o.PayIntentID != handoff.IntentID || o.PayMerchant != handoff.Merchant || o.PayPayoutAddress != handoff.PayoutAddress) {
		return Order{}, ErrConflict
	}
	if handoff.DeepLink != "" && handoff.DeepLink != "ynxpay://invoice/"+handoff.InvoiceID {
		return Order{}, ErrInvalidState
	}
	if hasBinding {
		// Reading the original attachment does not create another event or audit.
		return cloneOrder(o), nil
	}
	for id, bound := range s.s.Orders {
		if id != orderID && (bound.InvoiceID == handoff.InvoiceID || bound.PayIntentID == handoff.IntentID) {
			return Order{}, ErrConflict
		}
	}
	before, err := cloneSnapshot(s.s)
	if err != nil {
		return Order{}, err
	}
	o = cloneOrder(o)
	o.InvoiceID = handoff.InvoiceID
	o.PayIntentID = handoff.IntentID
	o.PayMerchant = handoff.Merchant
	o.PayPayoutAddress = handoff.PayoutAddress
	o.UpdatedAt = s.now()
	s.orderEventLocked(&o, actor, "buyer", "pay_handoff_created", "payment_pending", "invoice bound; payment is not yet committed")
	s.s.Orders[o.ID] = o
	s.auditLocked(actor, "buyer", "pay_invoice_bound", "order", o.ID, "pending", "awaiting authoritative settlement")
	if err := s.persistLocked(); err != nil {
		s.s = before
		return Order{}, err
	}
	return cloneOrder(o), nil
}

func (s *Store) ConfirmSettlement(orderID string, e SettlementEvidence) (result Order, resultErr error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	o, ok := s.s.Orders[orderID]
	if !ok {
		return Order{}, ErrNotFound
	}
	if !settlementMatchesOrder(o, e) {
		return Order{}, fmt.Errorf("%w: settlement evidence mismatch", ErrInvalidState)
	}
	if o.Settlement != nil {
		if !settlementWasApplied(o) {
			return Order{}, ErrInvalidState
		}
		if !sameSettlementObservation(*o.Settlement, e) {
			return Order{}, ErrConflict
		}
		// A late duplicate observes the original payment; it cannot rewind a
		// shipment/return/refund or consume the goods that were later restocked.
		return cloneOrder(o), nil
	}
	// Recovery may not have run since the reservation expired. A matching Pay
	// receipt alone cannot extend it or consume stock now reserved by others.
	// The original Pay receipt remains the reconciliation source; never pay again.
	if !o.ReservationExpiresAt.After(s.now()) {
		return Order{}, fmt.Errorf("%w: reservation expired; payment receipt requires reconciliation", ErrInvalidState)
	}
	if o.Status != "payment_pending" {
		return Order{}, fmt.Errorf("%w: settlement evidence mismatch", ErrInvalidState)
	}
	before, err := cloneSnapshot(s.s)
	if err != nil {
		return Order{}, err
	}
	defer func() {
		if resultErr != nil {
			s.s = before
		}
	}()
	if err := s.applyReservationLocked(o, true); err != nil {
		return Order{}, err
	}
	o.Status = "paid"
	o.Settlement = &e
	o.UpdatedAt = s.now()
	s.orderEventLocked(&o, "pay-settlement-verifier", "system", "settlement_confirmed", "paid", e.TransactionHash)
	s.s.Orders[o.ID] = o
	s.auditLocked("pay-settlement-verifier", "system", "settlement_confirmed", "order", o.ID, "paid", e.TransactionHash)
	if err := s.persistLocked(); err != nil {
		return Order{}, err
	}
	return cloneOrder(o), nil
}

func settlementMatchesOrder(o Order, e SettlementEvidence) bool {
	// Native invoice financial projections require their own original authority
	// and atom terms. A legacy display-unit receipt cannot settle that order.
	if strings.HasPrefix(o.PayIntentID, "npi_") {
		return false
	}
	if o.Currency != NativeSymbol || o.TotalYNXT <= 0 || !invoiceRecoveryID.MatchString(o.InvoiceID) || !invoiceRecoveryID.MatchString(o.PayIntentID) || o.PayMerchant == "" || o.PayPayoutAddress == "" {
		return false
	}
	if _, err := hex.DecodeString(strings.TrimPrefix(e.TransactionHash, "0x")); err != nil {
		return false
	}
	if _, err := hex.DecodeString(e.AuditHash); err != nil {
		return false
	}
	return o.InvoiceID != "" && e.InvoiceID == o.InvoiceID && e.IntentID == o.PayIntentID && e.Merchant == o.PayMerchant && sameBusinessAccount(e.PayoutAddress, o.PayPayoutAddress) && e.Status == "paid" && e.Currency == NativeSymbol && len(e.TransactionHash) == 66 && strings.HasPrefix(e.TransactionHash, "0x") && len(e.AuditHash) == 64 && sameBusinessAccount(e.Payer, o.Buyer) && e.BlockHeight > 0 && e.AmountYNXT == o.TotalYNXT && !e.ConfirmedAt.IsZero()
}

func sameSettlementObservation(a, b SettlementEvidence) bool {
	a.ConfirmedAt = a.ConfirmedAt.UTC()
	b.ConfirmedAt = b.ConfirmedAt.UTC()
	return a == b
}

func settlementWasApplied(o Order) bool {
	if o.Settlement == nil || !settlementMatchesOrder(o, *o.Settlement) {
		return false
	}
	switch o.Status {
	case "paid", "shipped", "delivered", "reviewed", "return_requested", "return_approved", "return_rejected", "refund_requested", "refund_approved", "refund_rejected", "refunded", "disputed":
		return true
	default:
		return false
	}
}

func (s *Store) BindRefundEvidence(actor, orderID string, e RefundEvidence) (result Order, resultErr error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	o, ok := s.s.Orders[orderID]
	if !ok {
		return Order{}, ErrNotFound
	}
	role, ok := s.sellerRoleLocked(o.StoreID, actor)
	if !ok || !sellerRoleAllows(role, permissionRefundApprove) {
		return Order{}, ErrUnauthorized
	}
	if strings.HasPrefix(o.PayIntentID, "npi_") {
		return Order{}, ErrInvalidState
	}
	if o.Status == "refunded" && o.Refund != nil && o.Refund.ID == e.ID && o.Refund.TransactionHash == e.TransactionHash {
		return cloneOrder(o), nil
	}
	validTxHash := (len(e.TransactionHash) == 64 && !strings.HasPrefix(e.TransactionHash, "0x")) || (len(e.TransactionHash) == 66 && strings.HasPrefix(e.TransactionHash, "0x"))
	if o.Status != "refund_approved" || o.Settlement == nil || e.ID == "" || e.IntentID != o.PayIntentID || e.Merchant != o.PayMerchant || e.Currency != NativeSymbol || e.Status != "recorded" || e.AmountYNXT != o.TotalYNXT || e.BlockHeight == 0 || e.RecordedAt.IsZero() || !validTxHash || len(e.AuditHash) != 64 || len(e.RequestHash) != 64 {
		return Order{}, fmt.Errorf("%w: refund evidence mismatch", ErrInvalidState)
	}
	before, err := cloneSnapshot(s.s)
	if err != nil {
		return Order{}, err
	}
	defer func() {
		if resultErr != nil {
			s.s = before
		}
	}()
	o.Refund = &e
	o.RefundStatus = "recorded_by_authoritative_pay"
	o.Status = "refunded"
	if o.Resolution != nil {
		resolution := *o.Resolution
		resolution.Status = "refunded"
		resolution.UpdatedAt = s.now()
		o.Resolution = &resolution
	}
	o.UpdatedAt = s.now()
	s.orderEventLocked(&o, actor, role, "pay_refund_bound", "refunded", e.TransactionHash)
	s.s.Orders[o.ID] = o
	s.auditLocked(actor, role, "pay_refund_bound", "order", o.ID, "refunded", "exact committed Pay refund evidence attached")
	if err := s.persistLocked(); err != nil {
		return Order{}, err
	}
	return cloneOrder(o), nil
}

func (s *Store) Order(actor, role, id string) (Order, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	o, ok := s.s.Orders[id]
	if !ok {
		return Order{}, ErrNotFound
	}
	switch role {
	case "buyer":
		if o.Buyer != actor {
			return Order{}, ErrUnauthorized
		}
	case "seller":
		sellerRole, ok := s.sellerRoleLocked(o.StoreID, actor)
		if !ok || !sellerRoleAllows(sellerRole, permissionSellerRead) {
			return Order{}, ErrUnauthorized
		}
	default:
		return Order{}, ErrUnauthorized
	}
	return s.orderCancellationProjectionLocked(o), nil
}
func (s *Store) Orders(actor, role string) []Order {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []Order{}
	for _, o := range s.s.Orders {
		allowed := role == "buyer" && o.Buyer == actor
		if role == "seller" {
			sellerRole, ok := s.sellerRoleLocked(o.StoreID, actor)
			allowed = ok && sellerRoleAllows(sellerRole, permissionSellerRead)
		}
		if allowed {
			out = append(out, s.orderCancellationProjectionLocked(o))
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	return out
}

func (s *Store) transition(actor, role, id, next string, shipment *Shipment, res *Resolution, review *Review, idempotencyKeys ...string) (Order, error) {
	return s.transitionOriginalReturn(actor, role, id, next, shipment, res, review, "", idempotencyKeys...)
}

func (s *Store) transitionOriginalReturn(actor, role, id, next string, shipment *Shipment, res *Resolution, review *Review, originalReturnID string, idempotencyKeys ...string) (result Order, resultErr error) {
	return s.transitionOriginalReturnReviewed(actor, role, id, next, shipment, res, review, originalReturnID, "", idempotencyKeys...)
}

func (s *Store) transitionOriginalReturnReviewed(actor, role, id, next string, shipment *Shipment, res *Resolution, review *Review, originalReturnID, expectedOrderToken string, idempotencyKeys ...string) (result Order, resultErr error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	// Enrich private copies only: retry hashes must keep representing the
	// caller's original intent, and later caller edits must not change evidence.
	if shipment != nil {
		value := *shipment
		shipment = &value
	}
	if res != nil {
		value := *res
		res = &value
	}
	if review != nil {
		value := *review
		review = &value
	}
	if shipment != nil && (len(shipment.Carrier) > 120 || len(shipment.TrackingNumber) > 200) {
		return Order{}, errors.New("shipment fields exceed limits")
	}
	if res != nil && (len(res.Reason) > 1000 || len(res.Explanation) > 5000) {
		return Order{}, errors.New("resolution fields exceed limits")
	}
	if review != nil && len(review.Body) > 5000 {
		return Order{}, errors.New("review exceeds limits")
	}
	o, ok := s.s.Orders[id]
	if !ok {
		return Order{}, ErrNotFound
	}
	buyer := role == "buyer" && o.Buyer == actor
	sellerRole := ""
	if role == "seller" {
		sellerRole, _ = s.sellerRoleLocked(o.StoreID, actor)
	}
	canFulfill := sellerRoleAllows(sellerRole, permissionFulfillmentWrite)
	canResolveReturn := sellerRoleAllows(sellerRole, permissionReturnResolve)
	canApproveRefund := sellerRoleAllows(sellerRole, permissionRefundApprove)
	// A replay may return a later order state, but it still requires the
	// actor's current authority for this action before exposing that record or
	// allowing the HTTP handler to retry downstream Pay/Trust work.
	authorized := false
	switch next {
	case "cancelled", "return_requested", "refund_requested", "disputed", "reviewed":
		authorized = buyer
	case "shipped":
		authorized = canFulfill
	case "delivered":
		authorized = buyer || canFulfill
	case "return_approved", "return_rejected":
		authorized = canResolveReturn
	case "refund_approved", "refund_rejected":
		authorized = canApproveRefund
	}
	if !authorized {
		return Order{}, ErrInvalidState
	}
	if originalReturnID != "" {
		if (next != "return_approved" && next != "return_rejected") || !invoiceRecoveryID.MatchString(originalReturnID) {
			return Order{}, ErrInvalidState
		}
		actual := ""
		for i := len(o.Timeline) - 1; i >= 0; i-- {
			if o.Timeline[i].Status == "return_requested" {
				actual = o.Timeline[i].ID
				break
			}
		}
		if actual == "" || actual != originalReturnID {
			return Order{}, ErrConflict
		}
	}
	request := originalTransitionRequestReviewed(id, next, shipment, res, review, originalReturnID, expectedOrderToken)
	requestDigest := ""
	if len(idempotencyKeys) > 0 {
		var replay bool
		var err error
		requestDigest, replay, err = s.idempotencyLocked(actor, "order.transition."+id, idempotencyKeys[0], request)
		if err != nil {
			return Order{}, err
		}
		if replay {
			if requestDigest != id {
				return Order{}, ErrConflict
			}
			return cloneOrder(o), nil
		}
	}
	if expectedOrderToken != "" {
		if !buyer || !validBuyerOrderReviewToken(expectedOrderToken) {
			return Order{}, ErrConflict
		}
		currentToken, err := buyerOrderReviewToken(s.orderCancellationProjectionLocked(o))
		if err != nil || currentToken != expectedOrderToken {
			return Order{}, ErrOrderReviewChanged
		}
	}
	allowed := false
	switch next {
	case "cancelled":
		allowed = buyer && o.Status == "payment_pending" && !s.nativeInvoiceCancellationBlockedLocked(o)
	case "shipped":
		allowed = canFulfill && o.Status == "paid" && originalOrderWasPaid(o) && shipment != nil && shipment.Carrier != "" && shipment.TrackingNumber != ""
	case "delivered":
		allowed = (buyer || canFulfill) && o.Status == "shipped"
	case "return_requested":
		allowed = buyer && (o.Status == "delivered" || o.Status == "reviewed") && res != nil
	case "refund_requested":
		allowed = buyer && (o.Status == "paid" || o.Status == "return_requested" || o.Status == "return_approved") && res != nil
	case "disputed":
		allowed = buyer && (o.Status == "paid" || o.Status == "shipped" || o.Status == "delivered" || o.Status == "reviewed" || o.Status == "return_requested" || o.Status == "return_approved" || o.Status == "refund_requested") && res != nil
	case "reviewed":
		allowed = buyer && o.Status == "delivered" && review != nil && review.Rating >= 1 && review.Rating <= 5
	case "return_approved", "return_rejected", "refund_approved", "refund_rejected":
		allowed = (strings.HasPrefix(next, "return") && canResolveReturn && o.Status == "return_requested") || (strings.HasPrefix(next, "refund") && canApproveRefund && (o.Status == "refund_requested" || (next == "refund_approved" && o.Status == "refund_approved")))
	}
	if !allowed {
		return Order{}, ErrInvalidState
	}
	before, err := cloneSnapshot(s.s)
	if err != nil {
		return Order{}, err
	}
	defer func() {
		if resultErr != nil {
			s.s = before
		}
	}()
	if next == "cancelled" {
		if err := s.applyReservationLocked(o, false); err != nil {
			return Order{}, err
		}
	}
	now := s.now()
	if shipment != nil {
		shipment.Status = next
		shipment.UpdatedAt = now
		o.Shipment = shipment
		o.LogisticsStatus = "seller_entered_unverified"
	}
	if res != nil {
		if o.Resolution != nil {
			if strings.TrimSpace(res.Reason) == "" {
				res.Reason = o.Resolution.Reason
			}
			if strings.TrimSpace(res.Explanation) == "" {
				res.Explanation = o.Resolution.Explanation
			}
			res.RequestedAt = o.Resolution.RequestedAt
		}
		res.Status = next
		if res.RequestedAt.IsZero() {
			res.RequestedAt = now
		}
		res.UpdatedAt = now
		o.Resolution = res
	}
	if review != nil {
		review.CreatedAt = now
		o.Review = review
	}
	switch next {
	case "refund_requested":
		o.RefundStatus = "requested_no_transfer"
	case "refund_approved":
		o.RefundStatus = "approved_pending_authoritative_pay_refund"
	case "refund_rejected":
		o.RefundStatus = "rejected_no_transfer"
	case "disputed":
		o.TrustStatus = "pending_gateway_handoff"
	}
	o.Status = next
	o.UpdatedAt = now
	s.orderEventLocked(&o, actor, role, "order_transition", next, "explicit authorized action")
	s.s.Orders[id] = o
	if len(idempotencyKeys) > 0 {
		s.recordIdempotencyLocked(actor, "order.transition."+id, idempotencyKeys[0], requestDigest, id)
	}
	s.auditLocked(actor, role, "order_transition", "order", id, next, "explicit authorized action")
	if err := s.persistLocked(); err != nil {
		return Order{}, err
	}
	return cloneOrder(o), nil
}

func validateStoreFields(name, description, policy, trustURL, settlementAccount string) error {
	if strings.TrimSpace(name) == "" || len(name) > 100 || len(description) > 3000 || len(policy) > 5000 || len(trustURL) > 500 {
		return errors.New("store profile fields exceed limits or name is missing")
	}
	if trustURL != "" {
		parsed, err := url.Parse(trustURL)
		if err != nil || parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil {
			return errors.New("Trust evidence URL must be absolute HTTPS")
		}
	}
	if settlementAccount != "" && !consensus.IsNativeAddress(settlementAccount) {
		return errors.New("settlement account must be canonical ynx1 address")
	}
	return nil
}
