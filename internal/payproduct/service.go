package payproduct

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/ed25519"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/nativewallet"
)

var identifierRE = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,127}$`)

type AIProvider interface {
	Complete(context.Context, string, string) (provider, model, result string, units int64, err error)
}
type Config struct {
	StorePath           string
	IntegrityKey        []byte
	GatewayKey          []byte
	BootstrapKey        string
	PublicBaseURL       string
	CentralMerchantID   string
	PayAPI              PayAPI
	AI                  AIProvider
	Sponsorship         SponsorshipProvider
	SponsorPolicy       SponsorPolicy
	Bridge              BridgeProvider
	StableApproval      *StableSettlementApproval
	QuantEvidenceKeys   map[string]ed25519.PublicKey
	QuantEvidenceMaxAge time.Duration
	HTTPClient          *http.Client
	Now                 func() time.Time
}
type Service struct {
	merchantAction      *merchantAdmission
	store               *Store
	pay                 PayAPI
	ai                  AIProvider
	sponsorship         SponsorshipProvider
	sponsorPolicy       SponsorPolicy
	bridge              BridgeProvider
	stableApproval      *StableSettlementApproval
	quantEvidenceKeys   map[string]ed25519.PublicKey
	quantEvidenceMaxAge time.Duration
	bootstrap           string
	publicBase          string
	centralMerchantID   string
	key                 []byte
	gatewayKey          []byte
	client              *http.Client
	now                 func() time.Time
	mutation            *sync.Mutex
	aiMu                *sync.Mutex
	aiCancels           map[string]context.CancelFunc
}

func New(cfg Config) (*Service, error) {
	if cfg.PayAPI == nil {
		return nil, errors.New("authoritative central Pay API is required")
	}
	if len(cfg.IntegrityKey) < 32 {
		return nil, errors.New("integrity key must contain at least 32 bytes")
	}
	if len(cfg.GatewayKey) < 32 {
		return nil, errors.New("Gateway assertion key must contain at least 32 bytes")
	}
	if len(cfg.BootstrapKey) < 24 {
		return nil, errors.New("merchant bootstrap key must contain at least 24 characters")
	}
	base := strings.TrimRight(cfg.PublicBaseURL, "/")
	u, err := url.Parse(base)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return nil, errors.New("public base URL must be absolute")
	}
	st, err := OpenStore(cfg.StorePath, cfg.IntegrityKey)
	if err != nil {
		return nil, err
	}
	client := cfg.HTTPClient
	if client == nil {
		client = newWebhookHTTPClient()
	}
	now := cfg.Now
	if now == nil {
		now = func() time.Time { return time.Now().UTC() }
	}
	if cfg.Sponsorship != nil {
		if err := cfg.SponsorPolicy.validate(); err != nil {
			return nil, err
		}
	}
	quantEvidenceKeys, quantEvidenceMaxAge, err := prepareQuantEvidenceConfig(cfg.QuantEvidenceKeys, cfg.QuantEvidenceMaxAge)
	if err != nil {
		return nil, err
	}
	service := &Service{store: st, pay: cfg.PayAPI, ai: cfg.AI, sponsorship: cfg.Sponsorship, sponsorPolicy: cfg.SponsorPolicy, bridge: cfg.Bridge, stableApproval: cfg.StableApproval, quantEvidenceKeys: quantEvidenceKeys, quantEvidenceMaxAge: quantEvidenceMaxAge, bootstrap: cfg.BootstrapKey, publicBase: base, centralMerchantID: strings.TrimSpace(cfg.CentralMerchantID), key: append([]byte(nil), cfg.IntegrityKey...), gatewayKey: append([]byte(nil), cfg.GatewayKey...), client: client, now: now, mutation: &sync.Mutex{}, aiMu: &sync.Mutex{}, aiCancels: map[string]context.CancelFunc{}}
	_ = service.store.Update(func(data *Snapshot) error {
		for id, run := range data.AIRuns {
			if run.Status == "running" {
				run.Status = "interrupted"
				run.UpdatedAt = now()
				data.AIRuns[id] = run
			}
		}
		return nil
	})
	return service, nil
}

type OnboardInput struct {
	DisplayName    string `json:"displayName"`
	PayoutAddress  string `json:"payoutAddress"`
	WebhookURL     string `json:"webhookUrl,omitempty"`
	IdempotencyKey string `json:"idempotencyKey"`
	OwnerAccount   string `json:"ownerAccount,omitempty"`
}
type OnboardResult struct {
	Merchant      Merchant `json:"merchant"`
	Credential    string   `json:"credential"`
	WebhookSecret string   `json:"webhookSecret"`
}

func (s *Service) Onboard(input OnboardInput) (OnboardResult, error) {
	s.mutation.Lock()
	defer s.mutation.Unlock()
	name := strings.TrimSpace(input.DisplayName)
	if len(name) < 2 || len(name) > 120 {
		return OnboardResult{}, errors.New("merchant display name must contain 2 to 120 characters")
	}
	payout, err := nativewallet.NormalizeNativeAddress(input.PayoutAddress)
	if err != nil {
		return OnboardResult{}, fmt.Errorf("invalid payout address: %w", err)
	}
	ownerAccount := strings.TrimSpace(input.OwnerAccount)
	if ownerAccount == "" {
		ownerAccount = payout
	}
	ownerAccount, err = nativewallet.NormalizeNativeAddress(ownerAccount)
	if err != nil {
		return OnboardResult{}, fmt.Errorf("invalid owner Wallet account: %w", err)
	}
	endpoint, err := validWebhookURL(input.WebhookURL)
	if err != nil {
		return OnboardResult{}, err
	}
	key, err := validKey(input.IdempotencyKey)
	if err != nil {
		return OnboardResult{}, err
	}
	requestHash := hashJSON(input)
	var existing OnboardResult
	var found bool
	err = s.store.View(func(data Snapshot) error {
		if idem, ok := data.Idempotency["onboard:"+key]; ok {
			if idem.RequestHash != requestHash {
				return errors.New("idempotency key reused with different onboarding request")
			}
			m := data.Merchants[idem.ObjectID]
			existing.Merchant = publicMerchant(m)
			found = true
		}
		return nil
	})
	if err != nil {
		return OnboardResult{}, err
	}
	if found {
		return OnboardResult{}, errors.New("onboarding replay is valid but credentials are one-time; use the existing credential")
	}
	credential := randomToken(32)
	webhookSecret := randomToken(32)
	invoicePublic, invoicePrivate, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return OnboardResult{}, fmt.Errorf("generate invoice signing key: %w", err)
	}
	now := s.now()
	id := "mrc_" + hashString(name, payout, key)[:20]
	centralMerchantID := s.centralMerchantID
	if centralMerchantID == "" {
		centralMerchantID = id
	}
	merchant := Merchant{ID: id, CentralMerchantID: centralMerchantID, DisplayName: name, PayoutAddress: payout, Status: "active", WebhookURL: endpoint, SecretVersion: 1, SecretHash: hashString(credential), CredentialCipher: s.seal(credential), WebhookSecretCipher: s.seal(webhookSecret), InvoiceSigningPublicKey: hex.EncodeToString(invoicePublic), InvoiceSigningPrivateCipher: s.seal(base64.RawStdEncoding.EncodeToString(invoicePrivate)), CreatedAt: now, UpdatedAt: now}
	owner := MerchantMember{ID: "mem_" + hashString(id, ownerAccount)[:20], MerchantID: id, Account: ownerAccount, Role: "owner", Status: "active", CreatedAt: now, UpdatedAt: now}
	err = s.store.Update(func(data *Snapshot) error {
		if _, ok := data.Merchants[id]; ok {
			return errors.New("merchant already exists")
		}
		data.Merchants[id] = merchant
		data.MerchantMembers[id+":"+ownerAccount] = owner
		data.Idempotency["onboard:"+key] = IdempotencyRecord{Scope: "onboard", Key: key, RequestHash: requestHash, ObjectID: id, CreatedAt: now}
		appendAudit(data, id, "bootstrap", "merchant.onboard", id, "committed", "merchant identity created", now)
		return nil
	})
	if err != nil {
		return OnboardResult{}, err
	}
	return OnboardResult{Merchant: publicMerchant(merchant), Credential: credential, WebhookSecret: webhookSecret}, nil
}

func (s *Service) Authenticate(method, path string, body []byte, header string) (Merchant, error) {
	parts := strings.Split(strings.TrimSpace(header), ":")
	if len(parts) < 7 || parts[0] != "YNX" {
		return Merchant{}, errors.New("merchant authorization must use YNX merchant:timestamp:nonce:signature")
	}
	merchantID, tsText, nonce, sig := parts[1], strings.Join(parts[2:len(parts)-2], ":"), parts[len(parts)-2], parts[len(parts)-1]
	if !identifierRE.MatchString(merchantID) || len(nonce) < 16 || len(nonce) > 128 {
		return Merchant{}, errors.New("invalid merchant authorization")
	}
	ts, err := time.Parse(time.RFC3339, tsText)
	if err != nil || absDuration(s.now().Sub(ts)) > 5*time.Minute {
		return Merchant{}, errors.New("merchant authorization timestamp expired")
	}
	var merchant Merchant
	err = s.store.View(func(data Snapshot) error {
		var ok bool
		merchant, ok = data.Merchants[merchantID]
		if !ok || merchant.Status != "active" {
			return errors.New("merchant is not active")
		}
		if _, seen := data.Nonces[merchantID+":"+nonce]; seen {
			return errors.New("merchant request replay rejected")
		}
		return nil
	})
	if err != nil {
		return Merchant{}, err
	}
	secret, err := s.open(merchant.CredentialCipher)
	if err != nil {
		return Merchant{}, errors.New("merchant credential unavailable")
	}
	material := strings.Join([]string{"YNX_PAY_PRODUCT_REQUEST_V1", strings.ToUpper(method), path, hexSHA(body), tsText, nonce}, "\n")
	expected := hmacHex([]byte(secret), []byte(material))
	if !hmac.Equal([]byte(expected), []byte(strings.ToLower(sig))) {
		return Merchant{}, errors.New("invalid merchant request signature")
	}
	err = s.store.Update(func(data *Snapshot) error {
		if _, seen := data.Nonces[merchantID+":"+nonce]; seen {
			return errors.New("merchant request replay rejected")
		}
		data.Nonces[merchantID+":"+nonce] = NonceRecord{MerchantID: merchantID, Nonce: nonce, SeenAt: s.now()}
		for k, v := range data.Nonces {
			if s.now().Sub(v.SeenAt) > 10*time.Minute {
				delete(data.Nonces, k)
			}
		}
		return nil
	})
	return merchant, err
}

type CatalogInput struct {
	Name           string `json:"name"`
	Description    string `json:"description,omitempty"`
	Amount         int64  `json:"amount"`
	IdempotencyKey string `json:"idempotencyKey"`
}

func (s *Service) CreateCatalog(merchant Merchant, input CatalogInput) (CatalogItem, error) {
	if len(strings.TrimSpace(input.Name)) < 2 || input.Amount <= 0 {
		return CatalogItem{}, errors.New("catalog item requires name and positive amount")
	}
	key, err := validKey(input.IdempotencyKey)
	if err != nil {
		return CatalogItem{}, err
	}
	id := "cat_" + hashString(merchant.ID, key)[:20]
	now := s.now()
	item := CatalogItem{ID: id, MerchantID: merchant.ID, Name: strings.TrimSpace(input.Name), Description: strings.TrimSpace(input.Description), Amount: input.Amount, Asset: NativeAsset, Active: true, CreatedAt: now}
	err = s.idempotentUpdate("catalog", merchant.ID, key, hashJSON(input), id, func(data *Snapshot) error {
		data.Catalog[id] = item
		appendAudit(data, merchant.ID, merchant.ID, "catalog.create", id, "committed", "", now)
		return nil
	})
	if err != nil {
		return CatalogItem{}, err
	}
	return item, nil
}

type InvoiceInput struct {
	CatalogItemID    string `json:"catalogItemId,omitempty"`
	Description      string `json:"description,omitempty"`
	Amount           int64  `json:"amount,omitempty"`
	TipAmount        int64  `json:"tipAmount,omitempty"`
	ExpiresInMinutes int64  `json:"expiresInMinutes"`
	IdempotencyKey   string `json:"idempotencyKey"`
}

func (s *Service) CreateInvoice(ctx context.Context, merchant Merchant, input InvoiceInput) (Invoice, error) {
	return s.createInvoice(ctx, merchant, input, nil)
}

func (s *Service) createInvoice(ctx context.Context, merchant Merchant, input InvoiceInput, binding *SplitInvoiceBinding) (Invoice, error) {
	s.mutation.Lock()
	defer s.mutation.Unlock()
	key, err := validKey(input.IdempotencyKey)
	if err != nil {
		return Invoice{}, err
	}
	if input.ExpiresInMinutes < 1 || input.ExpiresInMinutes > 24*60 {
		return Invoice{}, errors.New("invoice expiry must be between 1 and 1440 minutes")
	}
	var registered Merchant
	if err := s.store.View(func(data Snapshot) error {
		var err error
		registered, err = registeredInvoiceMerchant(data, merchant)
		return err
	}); err != nil {
		return Invoice{}, err
	}
	merchant = registered
	scope := "invoice:" + merchant.ID
	if existing, ok, err := s.idempotentInvoice(scope, key, invoiceRequestHash(input, binding)); err != nil {
		return Invoice{}, err
	} else if ok {
		return existing, nil
	}
	baseAmount := input.Amount
	description := strings.TrimSpace(input.Description)
	var itemID string
	if input.CatalogItemID != "" {
		err = s.store.View(func(data Snapshot) error {
			item, ok := data.Catalog[input.CatalogItemID]
			if !ok || item.MerchantID != merchant.ID || !item.Active {
				return errors.New("catalog item is unavailable")
			}
			baseAmount = item.Amount
			description = item.Name
			itemID = item.ID
			return nil
		})
		if err != nil {
			return Invoice{}, err
		}
	}
	if baseAmount <= 0 {
		return Invoice{}, errors.New("invoice amount must be positive")
	}
	if input.TipAmount < 0 || input.TipAmount > baseAmount {
		return Invoice{}, errors.New("tip must be non-negative and no greater than the base amount")
	}
	if baseAmount > int64(^uint64(0)>>1)-input.TipAmount {
		return Invoice{}, errors.New("invoice total exceeds supported range")
	}
	amount := baseAmount + input.TipAmount
	intent, err := s.pay.CreateIntent(ctx, merchant.CentralMerchantID, merchant.PayoutAddress, amount, "product-intent-"+key)
	if err != nil {
		return Invoice{}, err
	}
	if !identifierRE.MatchString(intent.ID) || intent.Merchant != merchant.CentralMerchantID || intent.PayoutAddress != merchant.PayoutAddress || intent.Amount != amount || intent.Currency != NativeAsset || intent.Status != "created" {
		return Invoice{}, errors.New("central Pay intent did not match the merchant request")
	}
	hours := (input.ExpiresInMinutes + 59) / 60
	central, err := s.pay.CreateInvoice(ctx, intent.ID, hours, "product-invoice-"+key)
	if err != nil {
		return Invoice{}, err
	}
	if !identifierRE.MatchString(central.ID) || central.IntentID != intent.ID || central.Currency != NativeAsset || central.Amount != amount || central.Merchant != merchant.CentralMerchantID || central.PayoutAddress != merchant.PayoutAddress || central.Status != "issued" || !central.DueAt.After(s.now()) {
		return Invoice{}, errors.New("central Pay invoice did not match the merchant request")
	}
	expiry := s.now().Add(time.Duration(input.ExpiresInMinutes) * time.Minute)
	if central.DueAt.Before(expiry) {
		expiry = central.DueAt
	}
	createdAt := s.now()
	invoice := Invoice{Version: InvoiceVersion, ID: "inv_" + hashString(central.ID, merchant.ID)[:20], CentralID: central.ID, IntentID: intent.ID, MerchantID: merchant.ID, MerchantName: merchant.DisplayName, PayoutAddress: merchant.PayoutAddress, CatalogItemID: itemID, Description: description, BaseAmount: baseAmount, TipAmount: input.TipAmount, Amount: amount, Asset: NativeAsset, Network: ChainID, Fee: NativeFeeYNXT, FeeBreakdown: FeeBreakdown{NetworkFee: NativeFeeYNXT, MerchantNet: amount, Source: "ynx-pay-fee-policy", AsOf: createdAt, Version: 1}, Status: "pending", ExpiresAt: expiry, CreatedAt: createdAt, SignatureKeyID: merchant.ID + "-invoice-v1", SigningPublicKey: merchant.InvoiceSigningPublicKey, SignatureAlgorithm: "ed25519"}
	if binding != nil {
		invoice.ExpectedPayer = binding.ExpectedPayer
		invoice.ExpectedPayerHash = hashString("YNX_PAY_EXPECTED_PAYER_V1", binding.ExpectedPayer)
		switch {
		case binding.ServiceBillID != "":
			invoice.Version = 5
			invoice.ServiceBillID = binding.ServiceBillID
			invoice.ServiceEvidenceDigest = binding.ServiceEvidenceDigest
		case binding.SplitPaymentID != "":
			invoice.Version = 4
			invoice.SplitPaymentID = binding.SplitPaymentID
			invoice.SplitShareID = binding.SplitShareID
		}
	}
	privateText, err := s.open(merchant.InvoiceSigningPrivateCipher)
	if err != nil {
		return Invoice{}, errors.New("merchant invoice signing key unavailable")
	}
	privateKey, err := base64.RawStdEncoding.DecodeString(privateText)
	if err != nil || len(privateKey) != ed25519.PrivateKeySize {
		return Invoice{}, errors.New("merchant invoice signing key invalid")
	}
	invoice.Signature = hex.EncodeToString(ed25519.Sign(ed25519.PrivateKey(privateKey), invoiceSigningMaterial(invoice)))
	err = s.idempotentUpdate("invoice", merchant.ID, key, invoiceRequestHash(input, binding), invoice.ID, func(data *Snapshot) error {
		if _, err := registeredInvoiceMerchant(*data, merchant); err != nil {
			return err
		}
		if err := claimInvoiceAliases(data, invoice); err != nil {
			return err
		}
		appendAudit(data, merchant.ID, merchant.ID, "invoice.create", invoice.ID, "committed", "central invoice "+central.ID, s.now())
		return nil
	})
	if err != nil {
		return Invoice{}, err
	}
	return invoice, nil
}

var errInvoiceSnapshotChanged = errors.New("original invoice changed before settlement claim")

func (s *Service) Invoice(ctx context.Context, id string) (Invoice, error) {
	if err := ctx.Err(); err != nil {
		return Invoice{}, err
	}
	var invoice Invoice
	var merchant Merchant
	err := s.store.View(func(data Snapshot) error {
		var ok bool
		invoice, ok = data.Invoices[id]
		if !ok {
			return errors.New("invoice not found")
		}
		merchant = data.Merchants[invoice.MerchantID]
		return nil
	})
	if err != nil {
		return Invoice{}, err
	}
	if err := ctx.Err(); err != nil {
		return Invoice{}, err
	}
	if invoice.Status == "committed" || invoice.Status == "late_payment_review" {
		if err := validateOriginalPaymentEvidence(invoice); err != nil {
			return Invoice{}, err
		}
		return invoice, nil
	}
	settlement, evidenceErr := s.pay.Settlement(ctx, invoice.CentralID)
	if err := ctx.Err(); err != nil {
		return Invoice{}, err
	}
	if evidenceErr == nil {
		confirmed, err := s.acceptSettlementContext(ctx, invoice, merchant, settlement)
		if err == nil {
			if err := ctx.Err(); err != nil {
				return Invoice{}, err
			}
			return confirmed, nil
		}
		if errors.Is(err, errInvoiceSnapshotChanged) || s.now().Before(invoice.ExpiresAt) {
			return Invoice{}, err
		}
	}
	if !s.now().Before(invoice.ExpiresAt) && invoice.Status != "expired" {
		original := invoice
		invoice.Status = "expired"
		if err := s.saveInvoice(ctx, invoice, original, "invoice.expired"); err != nil {
			return Invoice{}, err
		}
	}
	if err := s.store.View(func(data Snapshot) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		current, ok := data.Invoices[id]
		if !ok || hashJSON(current) != hashJSON(invoice) {
			return errInvoiceSnapshotChanged
		}
		return nil
	}); err != nil {
		return Invoice{}, err
	}
	return invoice, nil
}
func (s *Service) SubmitSettlement(ctx context.Context, id, payer, tx, key string) (Invoice, error) {
	s.mutation.Lock()
	defer s.mutation.Unlock()
	if err := ctx.Err(); err != nil {
		return Invoice{}, err
	}
	var invoice Invoice
	err := s.store.View(func(data Snapshot) error {
		var ok bool
		invoice, ok = data.Invoices[id]
		if !ok {
			return errors.New("invoice not found")
		}
		return nil
	})
	if err != nil {
		return Invoice{}, err
	}
	if invoice.Status == "expired" {
		return Invoice{}, errors.New("invoice expired")
	}
	if err := ctx.Err(); err != nil {
		return Invoice{}, err
	}
	settlement, err := s.pay.Settle(ctx, invoice.CentralID, payer, strings.ToLower(strings.TrimSpace(tx)), key)
	if err != nil {
		return Invoice{}, err
	}
	if settlement.Payer != payer || settlement.TransactionHash != strings.ToLower(strings.TrimSpace(tx)) {
		return Invoice{}, errors.New("authoritative settlement evidence is incomplete or mismatched")
	}
	var merchant Merchant
	_ = s.store.View(func(data Snapshot) error { merchant = data.Merchants[invoice.MerchantID]; return nil })
	return s.acceptSettlementContext(ctx, invoice, merchant, settlement)
}
func (s *Service) acceptSettlement(invoice Invoice, merchant Merchant, v chain.PaySettlement) (Invoice, error) {
	return s.acceptSettlementContext(context.Background(), invoice, merchant, v)
}
func (s *Service) acceptSettlementContext(ctx context.Context, invoice Invoice, merchant Merchant, v chain.PaySettlement) (Invoice, error) {
	return s.acceptSettlementGuarded(ctx, invoice, merchant, v, nil)
}
func (s *Service) acceptSettlementGuarded(ctx context.Context, invoice Invoice, merchant Merchant, v chain.PaySettlement, guard func() error) (Invoice, error) {
	if err := ctx.Err(); err != nil {
		return Invoice{}, err
	}
	originalInvoiceHash := hashJSON(invoice)
	_, payerErr := nativewallet.NormalizeNativeAddress(v.Payer)
	if payerErr != nil || !identifierRE.MatchString(v.ID) || v.CreatedAt.IsZero() || !walletTxPattern.MatchString(v.TransactionHash) || !walletDigestPattern.MatchString(v.AuditHash) {
		return Invoice{}, errors.New("authoritative settlement evidence is incomplete or mismatched")
	}
	if v.Status != "paid" || v.BlockNumber == 0 || v.InvoiceID != invoice.CentralID || v.IntentID != invoice.IntentID || v.Merchant != merchant.CentralMerchantID || v.PayoutAddress != invoice.PayoutAddress || v.Amount != invoice.Amount || v.Currency != NativeAsset || (invoice.ExpectedPayer != "" && (v.Payer != invoice.ExpectedPayer || invoice.ExpectedPayerHash != hashString("YNX_PAY_EXPECTED_PAYER_V1", invoice.ExpectedPayer))) || !strings.HasPrefix(v.TransactionHash, "0x") || len(v.TransactionHash) != 66 || len(v.AuditHash) != 64 || !identifierRE.MatchString(v.IdempotencyKey) {
		return Invoice{}, errors.New("authoritative settlement evidence is incomplete or mismatched")
	}
	invoice.Status = "committed"
	if !v.CreatedAt.Before(invoice.ExpiresAt) {
		invoice.Status = "late_payment_review"
	}
	auditID := "aud_" + hashString(invoice.MerchantID, "invoice.committed", invoice.ID, v.CreatedAt.Format(time.RFC3339Nano))[:20]
	invoice.Settlement = &SettlementEvidence{ID: v.ID, ChainID: ChainID, TransactionHash: v.TransactionHash, BlockNumber: v.BlockNumber, Finality: "committed", Payer: v.Payer, Payee: v.PayoutAddress, PayoutAddress: v.PayoutAddress, Amount: v.Amount, Asset: v.Currency, InvoiceID: invoice.ID, CentralInvoiceID: v.InvoiceID, IntentID: v.IntentID, IdempotencyKey: v.IdempotencyKey, ReceiptID: v.ID, Status: "committed", AuditHash: v.AuditHash, AuditID: auditID, CommittedAt: v.CreatedAt, Source: "authoritative-central-pay-api", SourceAsOf: v.CreatedAt, SourceVersion: 1, Confidence: "authoritative"}
	if err := s.store.Update(func(data *Snapshot) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if guard != nil {
			if err := guard(); err != nil {
				return err
			}
		}
		current, exists := data.Invoices[invoice.ID]
		if !exists || (current.Settlement == nil && hashJSON(current) != originalInvoiceHash) {
			return errInvoiceSnapshotChanged
		}
		pending, record, found, err := s.paymentDispatch(*data, invoice.ID)
		if err != nil {
			return err
		}
		if found {
			if pending.Payer != v.Payer || pending.TransactionHash != v.TransactionHash || pending.Key != v.IdempotencyKey {
				return errors.New("settlement does not match original payment operation")
			}
			invoice.Settlement.IntentDigest = pending.IntentDigest
			invoice.Settlement.RequestNonce = pending.RequestNonce
			mapKey := "wallet-payment-result:" + pending.TransactionHash
			if old, exists := data.Idempotency[mapKey]; exists && (old.RequestHash != pending.RequestHash || old.ObjectID != invoice.ID) {
				return errors.New("wallet payment result replay rejected")
			}
			if record.Phase != "confirmed" {
				data.Idempotency[mapKey] = IdempotencyRecord{Scope: "wallet-payment-result", Key: pending.TransactionHash, RequestHash: pending.RequestHash, ObjectID: invoice.ID, CreatedAt: s.now().UTC()}
				appendAudit(data, invoice.MerchantID, "wallet:"+pending.Payer, "payment.signed-intent.accept", invoice.ID, invoice.Status, pending.IntentDigest, s.now())
			}
			record.Phase = "confirmed"
			record.UpdatedAt = s.now().UTC()
			data.BusinessDispatches[paymentDispatchSlot(invoice.ID)] = record
		}
		claimed, replay, err := claimLegacySettlement(data, invoice)
		if err != nil {
			return err
		}
		if replay {
			invoice = claimed
			return nil
		}
		event := "invoice.committed"
		if invoice.Status == "late_payment_review" {
			event = "invoice.late-payment-review"
		}
		if err := s.enqueueWebhook(data, merchant, event, invoice.ID); err != nil {
			return err
		}
		data.Invoices[invoice.ID] = invoice
		appendAudit(data, invoice.MerchantID, "system", "invoice.committed", invoice.ID, "committed", "", s.now())
		return nil
	}); err != nil {
		return Invoice{}, err
	}
	return invoice, nil
}
func (s *Service) saveInvoice(ctx context.Context, invoice, original Invoice, action string) error {
	return s.store.Update(func(data *Snapshot) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if current, ok := data.Invoices[invoice.ID]; !ok || hashJSON(current) != hashJSON(original) {
			return errInvoiceSnapshotChanged
		}
		data.Invoices[invoice.ID] = invoice
		appendAudit(data, invoice.MerchantID, "system", action, invoice.ID, "committed", "", s.now())
		return nil
	})
}

func (s *Service) RotateWebhookSecret(merchant Merchant) (string, error) {
	secret := randomToken(32)
	at := s.now()
	err := s.store.Update(func(data *Snapshot) error {
		current, ok := data.Merchants[merchant.ID]
		if !ok || current.Status != "active" {
			return errors.New("webhook merchant is inactive")
		}
		current.SecretVersion++
		current.WebhookSecretCipher = s.seal(secret)
		current.UpdatedAt = at
		data.Merchants[current.ID] = current
		appendAudit(data, current.ID, current.ID, "webhook.secret.rotate", current.ID, "committed", fmt.Sprintf("version %d", current.SecretVersion), at)
		return nil
	})
	return secret, err
}
func (s *Service) SetWebhook(merchant Merchant, endpoint string) error {
	v, err := validWebhookURL(endpoint)
	if err != nil {
		return err
	}
	at := s.now()
	return s.store.Update(func(data *Snapshot) error {
		current, ok := data.Merchants[merchant.ID]
		if !ok || current.Status != "active" {
			return errors.New("webhook merchant is inactive")
		}
		current.WebhookURL, current.UpdatedAt = v, at
		data.Merchants[current.ID] = current
		for id, d := range data.Deliveries {
			if d.MerchantID == current.ID && (d.Status == "pending" || d.Status == "retrying") && (v == "" || d.Endpoint != v) {
				retireWebhookEndpoint(data, id, at)
			}
		}
		appendAudit(data, current.ID, current.ID, "webhook.endpoint.update", current.ID, "committed", "", at)
		return nil
	})
}

// A revoked URL is never silently redirected or re-enabled by changing it back.
// The existing audited manual replay can retain this original event for a new
// endpoint. No dispatch budget or original payload/signature is consumed here.
func retireWebhookEndpoint(data *Snapshot, id string, at time.Time) WebhookDelivery {
	d := detachedWebhookDelivery(data.Deliveries[id])
	d.Status, d.UpdatedAt = "dead_letter", at
	d.DeadLetteredAt, d.NextAttemptAt = &at, time.Time{}
	data.Deliveries[id] = d
	appendAudit(data, d.MerchantID, "system", "webhook.endpoint.revoked", id, "dead_letter", "original endpoint no longer configured", at)
	return d
}
func (s *Service) queueWebhook(merchant Merchant, event, objectID string) error {
	return s.store.Update(func(data *Snapshot) error { return s.enqueueWebhook(data, merchant, event, objectID) })
}

// Called in the original business transaction: no committed state can lose its
// notification between two separate writes. Rotation does not mint a new event.
func (s *Service) enqueueWebhook(data *Snapshot, merchant Merchant, event, objectID string) error {
	return s.enqueueWebhookReference(data, merchant, event, objectID, nil)
}

func detachedWebhookDelivery(d WebhookDelivery) WebhookDelivery {
	if d.NativeInvoice != nil {
		ref := *d.NativeInvoice
		d.NativeInvoice = &ref
	}
	if d.AttemptSignedAt != nil {
		at := *d.AttemptSignedAt
		d.AttemptSignedAt = &at
	}
	if d.DeadLetteredAt != nil {
		at := *d.DeadLetteredAt
		d.DeadLetteredAt = &at
	}
	return d
}

func webhookPayload(event, objectID, merchantID string, occurredAt time.Time, native *NativeWebhookReference) ([]byte, error) {
	payload := map[string]any{"event": event, "objectId": objectID, "merchantId": merchantID, "occurredAt": occurredAt}
	if native != nil {
		payload["nativeInvoice"] = native
	}
	return json.Marshal(payload)
}

// Only the verified native reconciliation path supplies a new reference. Old
// outboxes stay byte-identical; refs are never reconstructed from current data.
func (s *Service) enqueueWebhookReference(data *Snapshot, merchant Merchant, event, objectID string, native *NativeWebhookReference) error {
	for _, old := range data.Deliveries {
		if old.MerchantID == merchant.ID && old.EventType == event && old.ObjectID == objectID && old.ParentDeliveryID == "" {
			return nil
		}
	}
	if merchant.WebhookURL == "" {
		return nil
	}
	now := s.now().UTC()
	payload, err := webhookPayload(event, objectID, merchant.ID, now, native)
	if err != nil {
		return err
	}
	secret, err := s.open(merchant.WebhookSecretCipher)
	if err != nil {
		return err
	}
	id := "whd_" + hashString(event, objectID, fmt.Sprint(merchant.SecretVersion))[:20]
	if _, exists := data.Deliveries[id]; exists {
		return errors.New("webhook event identity is already bound")
	}
	payloadHash := hexSHA(payload)
	data.Deliveries[id] = detachedWebhookDelivery(WebhookDelivery{ID: id, MerchantID: merchant.ID, EventType: event, ObjectID: objectID, Endpoint: merchant.WebhookURL, NativeInvoice: native, PayloadHash: payloadHash, Signature: hmacHex([]byte(secret), webhookSigningMaterial(id, now, payloadHash)), SecretVersion: merchant.SecretVersion, Status: "pending", CreatedAt: now, UpdatedAt: now})
	return nil
}

// webhookEvent follows the original persisted replay lineage. Local delivery IDs
// may differ; a manual retry must retain the same recipient inbox event identity.
func webhookEvent(data Snapshot, id string) (WebhookDelivery, error) {
	seen := map[string]bool{}
	var previous WebhookDelivery
	for {
		d, ok := data.Deliveries[id]
		if !ok || seen[id] {
			return WebhookDelivery{}, errors.New("original webhook event requires recovery")
		}
		if previous.ID != "" && (d.MerchantID != previous.MerchantID || d.EventType != previous.EventType || d.ObjectID != previous.ObjectID || hashJSON(d.NativeInvoice) != hashJSON(previous.NativeInvoice)) {
			return WebhookDelivery{}, errors.New("webhook replay lineage changed")
		}
		seen[id] = true
		if d.ParentDeliveryID == "" {
			return d, nil
		}
		previous = d
		id = d.ParentDeliveryID
	}
}

func (s *Service) Deliver(ctx context.Context, id string) (WebhookDelivery, error) {
	s.mutation.Lock()
	defer s.mutation.Unlock()
	var d, event WebhookDelivery
	var merchant Merchant
	err := s.store.View(func(data Snapshot) error {
		var ok bool
		d, ok = data.Deliveries[id]
		if !ok {
			return errors.New("webhook delivery not found")
		}
		var err error
		event, err = webhookEvent(data, id)
		merchant = data.Merchants[d.MerchantID]
		return err
	})
	if err != nil {
		return d, err
	}
	if d.Status == "delivered" || d.Status == "dead_letter" || d.Status == "failed" {
		return d, nil
	}
	if d.Status != "pending" && d.Status != "retrying" {
		return d, errors.New("webhook delivery requires recovery")
	}
	if d.Attempt >= 5 || d.NextAttemptAt.After(s.now()) {
		return d, nil
	}
	if err := ctx.Err(); err != nil {
		return d, err
	}
	payload, err := webhookPayload(d.EventType, d.ObjectID, d.MerchantID, event.CreatedAt, event.NativeInvoice)
	if err != nil {
		return d, err
	}
	if hexSHA(payload) != d.PayloadHash {
		return d, errors.New("original webhook payload hash changed")
	}
	if merchant.ID != d.MerchantID || merchant.Status != "active" || merchant.SecretVersion < 1 {
		return d, errors.New("webhook merchant is inactive")
	}
	if merchant.WebhookURL == "" || merchant.WebhookURL != d.Endpoint {
		at := s.now().UTC()
		err := s.store.Update(func(data *Snapshot) error { d = retireWebhookEndpoint(data, id, at); return nil })
		return d, err
	}
	if endpoint, err := validWebhookURL(d.Endpoint); err != nil || endpoint == "" {
		return d, errors.New("invalid original webhook endpoint")
	}
	secret, err := s.open(merchant.WebhookSecretCipher)
	if err != nil || secret == "" {
		return d, errors.New("webhook signing secret unavailable")
	}
	signedAt := s.now().UTC()
	if signedAt.Before(d.CreatedAt) {
		return d, errors.New("webhook attempt clock precedes original delivery")
	}
	d.AttemptSignedAt = &signedAt
	d.AttemptSecretVersion = merchant.SecretVersion
	d.AttemptSignature = hmacHex([]byte(secret), webhookSigningMaterial(event.ID, signedAt, d.PayloadHash))
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, d.Endpoint, strings.NewReader(string(payload)))
	if err != nil {
		return d, err
	}
	// One durable attempt authorizes one POST. Neither the standard transport
	// nor an explicitly commissioned client receives a replayable request body.
	req.GetBody = nil
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-YNX-Event-ID", event.ID)
	req.Header.Set("X-YNX-Delivery-ID", event.ID)
	req.Header.Set("X-YNX-Timestamp", signedAt.Format(time.RFC3339Nano))
	req.Header.Set("X-YNX-Payload-SHA256", d.PayloadHash)
	req.Header.Set("X-YNX-Signature-Version", fmt.Sprint(d.AttemptSecretVersion))
	req.Header.Set("X-YNX-Signature", "v"+fmt.Sprint(d.AttemptSecretVersion)+"="+d.AttemptSignature)
	applyCorrelationHeaders(req)
	// Reserve the attempt AND its next allowed dispatch before network effects.
	// On response loss/cold restart this exact event remains bounded and retryable.
	d.Attempt++
	d.UpdatedAt = s.now().UTC()
	d.HTTPStatus = 0
	d.Status = "retrying"
	if d.Attempt >= 5 {
		d.Status = "dead_letter"
		at := d.UpdatedAt
		d.DeadLetteredAt = &at
		d.NextAttemptAt = time.Time{}
	} else {
		d.NextAttemptAt = d.UpdatedAt.Add(time.Duration(1<<min(d.Attempt, 6)) * time.Minute)
	}
	if err = s.store.Update(func(data *Snapshot) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		current := data.Merchants[d.MerchantID]
		if current.Status != "active" || current.SecretVersion != merchant.SecretVersion || current.WebhookSecretCipher != merchant.WebhookSecretCipher {
			return errors.New("webhook merchant signing version changed before dispatch")
		}
		if current.WebhookURL == "" || current.WebhookURL != d.Endpoint || data.Deliveries[id].Status == "dead_letter" {
			return errors.New("webhook endpoint revoked before dispatch")
		}
		data.Deliveries[id] = detachedWebhookDelivery(d)
		return nil
	}); err != nil {
		return d, err
	}
	client := *s.client
	if client.Timeout <= 0 || client.Timeout > webhookDispatchTimeout {
		client.Timeout = webhookDispatchTimeout
	}
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, sendErr := client.Do(req)
	if sendErr == nil {
		d.HTTPStatus = resp.StatusCode
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<20))
		_ = resp.Body.Close()
	}
	if sendErr == nil && d.HTTPStatus >= 200 && d.HTTPStatus < 300 {
		d.Status = "delivered"
		d.NextAttemptAt = time.Time{}
		d.DeadLetteredAt = nil
	}
	d.UpdatedAt = s.now().UTC()
	err = s.store.Update(func(data *Snapshot) error {
		// Endpoint revocation may commit while this already-reserved request is
		// in flight. Record its observation, but a failed late ACK cannot rearm it.
		if current := data.Deliveries[id]; current.Status == "dead_letter" && d.Status != "delivered" {
			d.Status, d.NextAttemptAt, d.DeadLetteredAt = current.Status, time.Time{}, current.DeadLetteredAt
		}
		data.Deliveries[id] = detachedWebhookDelivery(d)
		outcome := d.Status
		if sendErr != nil {
			outcome += " " + sendErr.Error()
		}
		appendAudit(data, d.MerchantID, "system", "webhook.deliver", id, outcome, "", s.now())
		return nil
	})
	return d, err
}

func (s *Service) ManualReplayWebhook(actor MerchantPrincipal, deliveryID, reason, key string) (WebhookDelivery, error) {
	if actor.Role != "owner" && actor.Role != "developer" {
		return WebhookDelivery{}, errors.New("owner or developer role required for webhook replay")
	}
	reason = strings.TrimSpace(reason)
	if len(reason) < 8 || len(reason) > 500 {
		return WebhookDelivery{}, errors.New("manual replay reason must contain 8 to 500 characters")
	}
	key, err := validKey(key)
	if err != nil {
		return WebhookDelivery{}, err
	}
	s.mutation.Lock()
	defer s.mutation.Unlock()
	var original, event WebhookDelivery
	var merchant Merchant
	if err := s.store.View(func(data Snapshot) error {
		var ok bool
		original, ok = data.Deliveries[deliveryID]
		if !ok || original.MerchantID != actor.Merchant.ID {
			return errors.New("webhook delivery not found")
		}
		if original.Status != "dead_letter" {
			return errors.New("only a dead-letter webhook can be manually replayed")
		}
		merchant = data.Merchants[original.MerchantID]
		var err error
		event, err = webhookEvent(data, original.ID)
		return err
	}); err != nil {
		return WebhookDelivery{}, err
	}
	requestHash := hashJSON(map[string]string{"deliveryId": deliveryID, "reason": reason})
	var replay WebhookDelivery
	var found bool
	if err := s.store.View(func(data Snapshot) error {
		if record, ok := data.Idempotency["webhook-replay:"+actor.Merchant.ID+":"+key]; ok {
			if record.RequestHash != requestHash {
				return errors.New("idempotency key reused with different webhook replay")
			}
			replay, found = data.Deliveries[record.ObjectID]
		}
		return nil
	}); err != nil || found {
		return replay, err
	}
	now := s.now().UTC()
	payload, err := webhookPayload(original.EventType, original.ObjectID, original.MerchantID, event.CreatedAt, event.NativeInvoice)
	if err != nil {
		return WebhookDelivery{}, err
	}
	secret, err := s.open(merchant.WebhookSecretCipher)
	if err != nil {
		return WebhookDelivery{}, errors.New("webhook signing secret unavailable")
	}
	id := "whd_" + hashString(original.ID, key, now.Format(time.RFC3339Nano))[:20]
	payloadHash := hexSHA(payload)
	replay = WebhookDelivery{ID: id, MerchantID: original.MerchantID, EventType: original.EventType, ObjectID: original.ObjectID, Endpoint: merchant.WebhookURL, NativeInvoice: event.NativeInvoice, PayloadHash: payloadHash, Signature: hmacHex([]byte(secret), webhookSigningMaterial(event.ID, now, payloadHash)), SecretVersion: merchant.SecretVersion, Status: "pending", ParentDeliveryID: original.ID, ManualReplayReason: reason, ReplayedBy: actor.Account, CreatedAt: now, UpdatedAt: now}
	if replay.Endpoint == "" {
		return WebhookDelivery{}, errors.New("merchant webhook endpoint is unavailable")
	}
	err = s.store.Update(func(data *Snapshot) error {
		data.Deliveries[id] = detachedWebhookDelivery(replay)
		record := IdempotencyRecord{Scope: "webhook-replay", Key: key, RequestHash: requestHash, ObjectID: id, CreatedAt: now}
		if s.merchantAction != nil {
			record.OriginalAccount = s.merchantAction.account
			record.OriginalBodyDigest = s.merchantAction.digest
		}
		data.Idempotency["webhook-replay:"+actor.Merchant.ID+":"+key] = record
		appendAudit(data, actor.Merchant.ID, actor.Account, "webhook.manual-replay", id, "queued", "dead-letter "+original.ID+"; reason: "+reason, now)
		return nil
	})
	return replay, err
}

func webhookSigningMaterial(id string, timestamp time.Time, payloadHash string) []byte {
	return []byte(strings.Join([]string{"YNX_PAY_WEBHOOK_V1", id, timestamp.UTC().Format(time.RFC3339Nano), payloadHash}, "\n"))
}

func (s *Service) RetryDue(ctx context.Context) []WebhookDelivery {
	ids := []string{}
	_ = s.store.View(func(data Snapshot) error {
		for id, delivery := range data.Deliveries {
			if (delivery.Status == "pending" || delivery.Status == "retrying") && (delivery.NextAttemptAt.IsZero() || !delivery.NextAttemptAt.After(s.now())) {
				ids = append(ids, id)
			}
		}
		return nil
	})
	sort.Strings(ids)
	results := make([]WebhookDelivery, 0, len(ids))
	for _, id := range ids {
		delivery, err := s.Deliver(ctx, id)
		if err == nil {
			results = append(results, delivery)
		}
	}
	return results
}

func (s *Service) Analytics(merchantID string) (Analytics, error) {
	out := Analytics{MerchantID: merchantID, GeneratedAt: s.now(), Source: "persistent-product-records-and-authoritative-settlements", AsOf: s.now(), Version: 1}
	err := s.store.View(func(data Snapshot) error {
		if _, ok := data.Merchants[merchantID]; !ok {
			return errors.New("merchant not found")
		}
		for _, v := range data.Invoices {
			if v.MerchantID == merchantID {
				out.InvoiceCount++
				if v.Status == "committed" {
					if v.Settlement == nil {
						return errOriginalPaymentEvidence
					}
					financials, err := paymentFinancials(data, v)
					if err != nil {
						return err
					}
					max := int64(^uint64(0) >> 1)
					if v.Amount <= 0 || out.GrossYNXT > max-v.Amount || financials.RefundedPrincipal < 0 || out.RefundedYNXT > max-financials.RefundedPrincipal {
						return errMerchantTotals
					}
					out.CommittedCount++
					out.GrossYNXT += v.Amount
					out.RefundedYNXT += financials.RefundedPrincipal
				}
			}
		}
		for _, v := range data.Refunds {
			if v.MerchantID == merchantID {
				out.RefundRequestCount++
				if v.Status == "refunded" && v.Evidence != nil {
					invoice, ok := data.Invoices[v.InvoiceID]
					if !ok || invoice.MerchantID != merchantID || invoice.Status != "committed" || invoice.Settlement == nil {
						return errors.New("original refund invoice requires reconciliation")
					}
				}
			}
		}
		for _, v := range data.Disputes {
			if v.MerchantID == merchantID {
				out.DisputeCount++
			}
		}
		for _, v := range data.Deliveries {
			if v.MerchantID == merchantID && (v.Status == "dead_letter" || v.Status == "failed") {
				out.FailedWebhookCount++
			}
		}
		out.NetYNXT = out.GrossYNXT - out.RefundedYNXT
		return nil
	})
	return out, err
}
func (s *Service) Export(merchantID string) ([]Invoice, error) {
	out := []Invoice{}
	err := s.store.View(func(data Snapshot) error {
		for _, v := range data.Invoices {
			if v.MerchantID == merchantID {
				out = append(out, v)
			}
		}
		sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.Before(out[j].CreatedAt) })
		return nil
	})
	return out, err
}
func (s *Service) SnapshotForMerchant(merchantID string) (Snapshot, error) {
	var out Snapshot
	err := s.store.View(func(data Snapshot) error {
		out = emptySnapshot()
		if m, ok := data.Merchants[merchantID]; ok {
			out.Merchants[merchantID] = publicMerchant(m)
		} else {
			return errors.New("merchant not found")
		}
		for k, v := range data.Catalog {
			if v.MerchantID == merchantID {
				out.Catalog[k] = v
			}
		}
		for k, v := range data.MerchantMembers {
			if v.MerchantID == merchantID {
				out.MerchantMembers[k] = v
			}
		}
		for k, v := range data.Invoices {
			if v.MerchantID == merchantID {
				out.Invoices[k] = v
			}
		}
		for k, v := range data.Refunds {
			if v.MerchantID == merchantID {
				out.Refunds[k] = v
			}
		}
		for k, v := range data.Disputes {
			if v.MerchantID == merchantID {
				out.Disputes[k] = v
			}
		}
		for k, v := range data.Deliveries {
			if v.MerchantID == merchantID {
				out.Deliveries[k] = v
			}
		}
		for k, v := range data.AIRuns {
			if v.MerchantID == merchantID {
				out.AIRuns[k] = v
			}
		}
		for k, v := range data.Sponsorships {
			if v.MerchantID == merchantID {
				out.Sponsorships[k] = v
			}
		}
		for k, v := range data.BridgeTransfers {
			if invoice, ok := data.Invoices[v.InvoiceID]; ok && invoice.MerchantID == merchantID {
				out.BridgeTransfers[k] = v
			}
		}
		for k, v := range data.RouteQuotes {
			if invoice, ok := data.Invoices[v.InvoiceID]; ok && invoice.MerchantID == merchantID {
				out.RouteQuotes[k] = v
			}
		}
		for k, v := range data.RecurringDrafts {
			if v.MerchantID == merchantID {
				out.RecurringDrafts[k] = v
			}
		}
		for k, v := range data.SplitPayments {
			if v.MerchantID == merchantID {
				out.SplitPayments[k] = v
			}
		}
		for k, v := range data.QuantBills {
			if v.MerchantID == merchantID {
				out.QuantBills[k] = v
			}
		}
		for _, v := range data.Audit {
			if v.MerchantID == merchantID {
				out.Audit = append(out.Audit, v)
			}
		}
		out.Idempotency = nil
		out.Nonces = nil
		out.ConsoleSessions = nil
		out.GatewaySeen = nil
		out.MerchantActions = nil
		out.BusinessDispatches = nil
		return nil
	})
	return out, err
}

func (s *Service) idempotentInvoice(scope, key, requestHash string) (Invoice, bool, error) {
	var out Invoice
	var ok bool
	err := s.store.View(func(data Snapshot) error {
		if r, found := data.Idempotency[scope+":"+key]; found {
			if r.RequestHash != requestHash {
				return errors.New("idempotency key reused with different request")
			}
			out, ok = data.Invoices[r.ObjectID]
			if !ok {
				return errors.New("original invoice receipt requires recovery")
			}
		}
		return nil
	})
	return out, ok, err
}
func (s *Service) idempotentUpdate(scope, merchant, key, requestHash, objectID string, fn func(*Snapshot) error) error {
	return s.store.Update(func(data *Snapshot) error {
		id := scope + ":" + merchant + ":" + key
		if existing, ok := data.Idempotency[id]; ok {
			if existing.RequestHash != requestHash {
				return errors.New("idempotency key reused with different request")
			}
			return nil
		}
		if err := fn(data); err != nil {
			return err
		}
		record := IdempotencyRecord{Scope: scope, Key: key, RequestHash: requestHash, ObjectID: objectID, CreatedAt: s.now()}
		if s.merchantAction != nil {
			record.OriginalAccount = s.merchantAction.account
			record.OriginalBodyDigest = s.merchantAction.digest
		}
		data.Idempotency[id] = record
		return nil
	})
}
func (s *Service) seal(value string) string {
	block, _ := aes.NewCipher(s.key[:32])
	aead, _ := cipher.NewGCM(block)
	nonce := make([]byte, aead.NonceSize())
	_, _ = rand.Read(nonce)
	return base64.RawStdEncoding.EncodeToString(append(nonce, aead.Seal(nil, nonce, []byte(value), []byte("YNX_PAY_PRODUCT_SECRET_V1"))...))
}
func (s *Service) open(value string) (string, error) {
	raw, err := base64.RawStdEncoding.DecodeString(value)
	if err != nil {
		return "", err
	}
	block, _ := aes.NewCipher(s.key[:32])
	aead, _ := cipher.NewGCM(block)
	if len(raw) < aead.NonceSize() {
		return "", errors.New("secret ciphertext invalid")
	}
	plain, err := aead.Open(nil, raw[:aead.NonceSize()], raw[aead.NonceSize():], []byte("YNX_PAY_PRODUCT_SECRET_V1"))
	return string(plain), err
}
func publicMerchant(m Merchant) Merchant {
	m.SecretHash = ""
	m.CredentialCipher = ""
	m.WebhookSecretCipher = ""
	m.InvoiceSigningPrivateCipher = ""
	return m
}
func invoiceSigningMaterial(v Invoice) []byte {
	if v.Version == 1 {
		return []byte(strings.Join([]string{"YNX_PAY_INVOICE_V1", fmt.Sprint(v.Version), v.ID, v.CentralID, v.IntentID, v.MerchantID, v.MerchantName, v.PayoutAddress, fmt.Sprint(v.Amount), v.Asset, v.Network, fmt.Sprint(v.Fee), v.ExpiresAt.UTC().Format(time.RFC3339Nano), v.CreatedAt.UTC().Format(time.RFC3339Nano), v.SignatureKeyID, v.SigningPublicKey, v.SignatureAlgorithm}, "|"))
	}
	fee := v.FeeBreakdown
	base := []string{fmt.Sprint(v.Version), v.ID, v.CentralID, v.IntentID, v.MerchantID, v.MerchantName, v.PayoutAddress, fmt.Sprint(v.Amount), v.Asset, v.Network, fmt.Sprint(v.Fee), fmt.Sprint(fee.NetworkFee), fmt.Sprint(fee.ProviderCost), fmt.Sprint(fee.ProtocolFee), fmt.Sprint(fee.Burn), fmt.Sprint(fee.Treasury), fmt.Sprint(fee.MerchantNet), fmt.Sprint(fee.SponsorCost), fmt.Sprint(fee.UserRebate), fee.Source, fee.AsOf.UTC().Format(time.RFC3339Nano), fmt.Sprint(fee.Version)}
	if v.Version == 2 {
		return []byte(strings.Join(append([]string{"YNX_PAY_INVOICE_V2"}, append(base, v.ExpiresAt.UTC().Format(time.RFC3339Nano), v.CreatedAt.UTC().Format(time.RFC3339Nano), v.SignatureKeyID, v.SigningPublicKey, v.SignatureAlgorithm)...), "|"))
	}
	v3 := append(base, fmt.Sprint(v.BaseAmount), fmt.Sprint(v.TipAmount), v.ExpiresAt.UTC().Format(time.RFC3339Nano), v.CreatedAt.UTC().Format(time.RFC3339Nano), v.SignatureKeyID, v.SigningPublicKey, v.SignatureAlgorithm)
	if v.Version == 3 {
		return []byte(strings.Join(append([]string{"YNX_PAY_INVOICE_V3"}, v3...), "|"))
	}
	if v.Version == 4 {
		return []byte(strings.Join(append([]string{"YNX_PAY_INVOICE_V4"}, append(v3, v.SplitPaymentID, v.SplitShareID, v.ExpectedPayerHash)...), "|"))
	}
	return []byte(strings.Join(append([]string{"YNX_PAY_INVOICE_V5"}, append(v3, v.ServiceBillID, v.ServiceEvidenceDigest, v.ExpectedPayerHash)...), "|"))
}
func appendAudit(data *Snapshot, merchant, actor, action, object, outcome, detail string, at time.Time) {
	data.Audit = append(data.Audit, AuditEntry{ID: "aud_" + hashString(merchant, action, object, at.Format(time.RFC3339Nano))[:20], MerchantID: merchant, Actor: actor, Action: action, ObjectID: object, Outcome: outcome, Detail: detail, At: at})
}
func validKey(v string) (string, error) {
	v = strings.TrimSpace(v)
	if len(v) < 8 || len(v) > 128 || !identifierRE.MatchString(v) {
		return "", errors.New("idempotency key must contain 8 to 128 safe characters")
	}
	return v, nil
}
func validWebhookURL(v string) (string, error) {
	v = strings.TrimSpace(v)
	if v == "" {
		return "", nil
	}
	u, err := url.Parse(v)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.Fragment != "" || u.Opaque != "" {
		return "", errors.New("webhook endpoint must be absolute HTTPS without userinfo")
	}
	return u.String(), nil
}
func hashJSON(v any) string         { raw, _ := json.Marshal(v); return hexSHA(raw) }
func hexSHA(v []byte) string        { h := sha256.Sum256(v); return hex.EncodeToString(h[:]) }
func hashString(v ...string) string { return hexSHA([]byte(strings.Join(v, "|"))) }
func hmacHex(key, msg []byte) string {
	h := hmac.New(sha256.New, key)
	_, _ = h.Write(msg)
	return hex.EncodeToString(h.Sum(nil))
}
func randomToken(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}
func absDuration(v time.Duration) time.Duration {
	if v < 0 {
		return -v
	}
	return v
}
