package payproduct

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

const refundAuthorizationDomain = "YNX_PAY_REFUND_AUTHORIZATION_V1"

type RefundAuthorization struct {
	Version          string `json:"version"`
	RequestID        string `json:"requestId"`
	InvoiceID        string `json:"invoiceId"`
	ChainID          string `json:"chainId"`
	MerchantID       string `json:"merchantId"`
	Account          string `json:"account"`
	AccountPublicKey string `json:"accountPublicKey"`
	Payer            string `json:"payer"`
	Amount           int64  `json:"amount"`
	Asset            string `json:"asset"`
	TransactionHash  string `json:"transactionHash"`
	IssuedAt         string `json:"issuedAt"`
	WalletSignature  string `json:"walletSignature"`
}

type AuthorizedRefundSubmission struct {
	RequestID           string `json:"requestId"`
	InvoiceID           string `json:"invoiceId"`
	IntentID            string `json:"intentId"`
	MerchantID          string `json:"merchantId"`
	MerchantAccount     string `json:"merchantAccount"`
	Payer               string `json:"payer"`
	Amount              int64  `json:"amount"`
	Asset               string `json:"asset"`
	Reason              string `json:"reason"`
	TransactionHash     string `json:"transactionHash"`
	AuthorizationDigest string `json:"authorizationDigest"`
	IdempotencyKey      string `json:"idempotencyKey"`
}

type AuthoritativeRefundEvidence struct {
	ID              string    `json:"id"`
	RequestID       string    `json:"requestId"`
	InvoiceID       string    `json:"invoiceId"`
	IntentID        string    `json:"intentId"`
	ChainID         string    `json:"chainId"`
	MerchantID      string    `json:"merchantId"`
	MerchantAccount string    `json:"merchantAccount"`
	Payer           string    `json:"payer"`
	Amount          int64     `json:"amount"`
	Asset           string    `json:"asset"`
	TransactionHash string    `json:"transactionHash"`
	BlockNumber     uint64    `json:"blockNumber"`
	Finality        string    `json:"finality"`
	Status          string    `json:"status"`
	ReceiptID       string    `json:"receiptId"`
	AuditHash       string    `json:"auditHash"`
	CommittedAt     time.Time `json:"committedAt"`
	Source          string    `json:"source"`
	SourceAsOf      time.Time `json:"sourceAsOf"`
	SourceVersion   int       `json:"sourceVersion"`
	Confidence      string    `json:"confidence"`
}

type AuthorizedRefundAPI interface {
	CreateAuthorizedRefund(context.Context, AuthorizedRefundSubmission) (chain.RefundRecord, error)
	RefundEvidence(context.Context, string) (AuthoritativeRefundEvidence, error)
}

func (s *Service) SubmitRefundAuthorization(ctx context.Context, actor MerchantPrincipal, requestID string, authorization RefundAuthorization, key string) (RefundRequest, error) {
	if actor.Role != "owner" && actor.Role != "finance" {
		return RefundRequest{}, errors.New("owner or finance role required for refund submission")
	}
	api, ok := s.pay.(AuthorizedRefundAPI)
	if guarded, scoped := s.pay.(*merchantGuardedPay); scoped {
		_, ok = guarded.original.(AuthorizedRefundAPI)
	}
	if !ok {
		return RefundRequest{}, errors.New("authoritative refund transaction API is unavailable")
	}
	key, err := validKey(key)
	if err != nil {
		return RefundRequest{}, err
	}
	s.mutation.Lock()
	defer s.mutation.Unlock()
	if err := ctx.Err(); err != nil {
		return RefundRequest{}, err
	}
	var request RefundRequest
	var invoice Invoice
	err = s.store.View(func(data Snapshot) error {
		var found bool
		request, found = data.Refunds[requestID]
		if !found || request.MerchantID != actor.Merchant.ID {
			return errors.New("refund request not found")
		}
		invoice, found = data.Invoices[request.InvoiceID]
		if !found || invoice.ID != request.InvoiceID || invoice.MerchantID != request.MerchantID {
			return errors.New("original refund invoice requires recovery")
		}
		if request.Status == "refunded" {
			if request.Evidence == nil || invoice.Settlement == nil {
				return errors.New("original refund evidence requires recovery")
			}
			if _, err := paymentFinancials(data, invoice); err != nil {
				return err
			}
			return nil
		}
		if request.Status != "requested" && request.Status != "submitted" {
			return errors.New("refund request is not awaiting merchant authorization")
		}
		return nil
	})
	if err != nil || request.Status == "refunded" {
		return request, err
	}
	issued, err := strictMilliseconds(authorization.IssuedAt)
	if err != nil || issued.After(s.now().Add(30*time.Second)) || s.now().Sub(issued) > 5*time.Minute {
		return RefundRequest{}, errors.New("refund authorization time is invalid or expired")
	}
	if authorization.Version != "1" || !walletNoncePattern.MatchString(authorization.RequestID) || authorization.InvoiceID != invoice.ID || authorization.ChainID != ChainID || authorization.MerchantID != actor.Merchant.ID || authorization.Account != actor.Account || authorization.Payer != request.Payer || authorization.Amount != request.Amount || authorization.Asset != invoice.Asset || !walletTxPattern.MatchString(strings.ToLower(authorization.TransactionHash)) || !walletSignaturePattern.MatchString(strings.ToLower(authorization.WalletSignature)) {
		return RefundRequest{}, errors.New("refund authorization does not match the request, merchant, or Wallet session")
	}
	unsigned := map[string]any{"version": authorization.Version, "requestId": authorization.RequestID, "invoiceId": authorization.InvoiceID, "chainId": authorization.ChainID, "merchantId": authorization.MerchantID, "account": authorization.Account, "accountPublicKey": authorization.AccountPublicKey, "payer": authorization.Payer, "amount": authorization.Amount, "asset": authorization.Asset, "transactionHash": strings.ToLower(authorization.TransactionHash), "issuedAt": authorization.IssuedAt}
	if err := verifyCompactWalletSignature(authorization.Account, authorization.AccountPublicKey, strings.ToLower(authorization.WalletSignature), refundAuthorizationDomain+"\n"+string(mustCanonical(unsigned))); err != nil {
		return RefundRequest{}, err
	}
	digest := digestCanonical(refundAuthorizationDomain, unsigned)
	if request.Status == "submitted" {
		if request.AuthorizationDigest == digest && request.RefundTransactionHash == strings.ToLower(authorization.TransactionHash) && request.ApprovedBy == actor.Account {
			return request, nil
		}
		return RefundRequest{}, errors.New("submitted refund authorization does not match the idempotent replay")
	}
	submission := AuthorizedRefundSubmission{RequestID: request.ID, InvoiceID: invoice.CentralID, IntentID: invoice.IntentID, MerchantID: actor.Merchant.CentralMerchantID, MerchantAccount: actor.Account, Payer: request.Payer, Amount: request.Amount, Asset: invoice.Asset, Reason: request.Reason, TransactionHash: strings.ToLower(authorization.TransactionHash), AuthorizationDigest: digest, IdempotencyKey: key}
	originalRequestHash, originalInvoiceHash := hashJSON(request), hashJSON(invoice)
	// Durable reservation precedes the first external effect. An unknown result
	// cannot be reopened by a new key, authorization or process restart.
	now := s.now().UTC()
	request.Status, request.ApprovedBy, request.AuthorizationDigest, request.RefundTransactionHash, request.SubmittedAt, request.UpdatedAt = "unknown", actor.Account, digest, submission.TransactionHash, &now, now
	slot := hashString("YNX_PAY_ORIGINAL_REFUND_DISPATCH_V1", request.ID)
	if err = s.store.Update(func(data *Snapshot) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		if hashJSON(data.Refunds[request.ID]) != originalRequestHash || hashJSON(data.Invoices[invoice.ID]) != originalInvoiceHash {
			return errors.New("original refund outcome requires recovery")
		}
		for id, candidate := range data.Refunds {
			if id != request.ID && (candidate.AuthorizationDigest == digest || (candidate.RefundTransactionHash != "" && candidate.RefundTransactionHash == request.RefundTransactionHash)) {
				return errors.New("refund authorization or transaction already reserved")
			}
		}
		if data.BusinessDispatches == nil {
			data.BusinessDispatches = map[string]BusinessDispatchRecord{}
		}
		if _, exists := data.BusinessDispatches[slot]; exists {
			return errors.New("original refund dispatch requires recovery")
		}
		data.BusinessDispatches[slot] = BusinessDispatchRecord{Account: actor.Account, MerchantID: request.MerchantID, RequestHash: hashJSON(submission), Operation: "refund.submit", IdempotencyKey: key, Phase: "unknown", ResultCipher: s.seal(string(mustCanonical(submission))), UpdatedAt: now}
		data.Refunds[request.ID] = request
		return nil
	}); err != nil {
		return RefundRequest{}, err
	}
	reservedRequestHash := hashJSON(request)
	if err := ctx.Err(); err != nil {
		return RefundRequest{}, err
	}
	central, err := api.CreateAuthorizedRefund(ctx, submission)
	if err != nil {
		return RefundRequest{}, err
	}
	if !identifierRE.MatchString(central.ID) || central.IntentID != invoice.IntentID || central.Amount != request.Amount || central.Currency != invoice.Asset || (central.Status != "submitted" && central.Status != "pending") || central.IdempotencyKey != key {
		return RefundRequest{}, errors.New("central Pay refund submission was incomplete or mismatched")
	}
	now = s.now().UTC()
	request.Status, request.ApprovedBy, request.AuthorizationDigest, request.RefundTransactionHash, request.CentralRefundID, request.SubmittedAt, request.UpdatedAt = "submitted", actor.Account, digest, strings.ToLower(authorization.TransactionHash), central.ID, &now, now
	err = s.store.Update(func(data *Snapshot) error {
		current := data.Refunds[request.ID]
		if hashJSON(current) != reservedRequestHash || hashJSON(data.Invoices[invoice.ID]) != originalInvoiceHash {
			return errors.New("refund request state changed")
		}
		record, exists := data.BusinessDispatches[slot]
		if !exists || record.Phase != "unknown" || record.RequestHash != hashJSON(submission) || record.IdempotencyKey != key || record.Account != actor.Account || record.MerchantID != request.MerchantID || record.Operation != "refund.submit" {
			return errors.New("original refund dispatch changed")
		}
		for id, candidate := range data.Refunds {
			if id != request.ID && candidate.AuthorizationDigest == digest {
				return errors.New("refund Wallet authorization replay rejected")
			}
			if id != request.ID && candidate.RefundTransactionHash == request.RefundTransactionHash && candidate.RefundTransactionHash != "" {
				return errors.New("refund transaction replay rejected")
			}
		}
		record.Phase = "submitted"
		record.UpdatedAt = now
		data.BusinessDispatches[slot] = record
		data.Refunds[request.ID] = request
		appendAudit(data, request.MerchantID, actor.Account, "refund.submit", request.ID, "submitted", digest, now)
		return nil
	})
	return request, err
}

func (s *Service) RefreshRefund(ctx context.Context, actor MerchantPrincipal, requestID string) (RefundRequest, error) {
	if err := ctx.Err(); err != nil {
		return RefundRequest{}, err
	}
	if actor.Role != "owner" && actor.Role != "finance" && actor.Role != "support" {
		return RefundRequest{}, errors.New("merchant case role required")
	}
	api, ok := s.pay.(AuthorizedRefundAPI)
	if guarded, scoped := s.pay.(*merchantGuardedPay); scoped {
		_, ok = guarded.original.(AuthorizedRefundAPI)
	}
	if !ok {
		return RefundRequest{}, errors.New("authoritative refund evidence API is unavailable")
	}
	var request RefundRequest
	var invoice Invoice
	if err := s.store.View(func(data Snapshot) error {
		var found bool
		request, found = data.Refunds[requestID]
		if !found || request.MerchantID != actor.Merchant.ID {
			return errors.New("refund request not found")
		}
		invoice, found = data.Invoices[request.InvoiceID]
		if !found || invoice.ID != request.InvoiceID || invoice.MerchantID != request.MerchantID {
			return errors.New("original refund invoice requires recovery")
		}
		if request.Status == "refunded" && request.Evidence != nil {
			if invoice.Settlement == nil {
				return errors.New("original refund invoice requires recovery")
			}
			if _, err := paymentFinancials(data, invoice); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return RefundRequest{}, err
	}
	if err := ctx.Err(); err != nil {
		return RefundRequest{}, err
	}
	if request.Status == "refunded" && request.Evidence != nil {
		return request, nil
	}
	if request.Status == "unknown" && request.CentralRefundID == "" {
		guarded, ok := s.pay.(*merchantGuardedPay)
		if !ok {
			return request, nil
		}
		return guarded.recoverOriginalRefundResponse(ctx, actor, request, invoice)
	}
	if request.Status != "submitted" || request.CentralRefundID == "" {
		return RefundRequest{}, errors.New("refund has not been submitted with merchant Wallet authorization")
	}
	evidence, err := api.RefundEvidence(ctx, request.CentralRefundID)
	if currentErr := ctx.Err(); currentErr != nil {
		return RefundRequest{}, currentErr
	}
	if err != nil {
		return RefundRequest{}, err
	}
	if !walletDigestPattern.MatchString(evidence.AuditHash) || !walletTxPattern.MatchString(evidence.TransactionHash) || !identifierRE.MatchString(evidence.ReceiptID) {
		return RefundRequest{}, errors.New("authoritative refund evidence is incomplete or mismatched")
	}
	if evidence.ID != request.CentralRefundID || evidence.RequestID != request.ID || evidence.InvoiceID != invoice.CentralID || evidence.IntentID != invoice.IntentID || evidence.ChainID != ChainID || evidence.MerchantID != actor.Merchant.CentralMerchantID || evidence.MerchantAccount != request.ApprovedBy || evidence.Payer != request.Payer || evidence.Amount != request.Amount || evidence.Asset != invoice.Asset || strings.ToLower(evidence.TransactionHash) != request.RefundTransactionHash || evidence.BlockNumber == 0 || evidence.Finality != "committed" || evidence.Status != "refunded" || evidence.ReceiptID == "" || len(evidence.AuditHash) != 64 || evidence.CommittedAt.IsZero() || evidence.Source != "authoritative-central-pay-api" || evidence.SourceAsOf.IsZero() || evidence.SourceVersion <= 0 || evidence.Confidence != "authoritative" {
		return RefundRequest{}, errors.New("authoritative refund evidence is incomplete or mismatched")
	}
	originalRequestHash, originalInvoiceHash := hashJSON(request), hashJSON(invoice)
	now := s.now().UTC()
	request.Status, request.Evidence, request.UpdatedAt = "refunded", &evidence, now
	err = s.store.Update(func(data *Snapshot) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		current := data.Refunds[request.ID]
		if current.Status != "submitted" || hashJSON(current) != originalRequestHash || hashJSON(data.Invoices[invoice.ID]) != originalInvoiceHash {
			return errors.New("original refund request or invoice changed during readback")
		}
		for id, other := range data.Refunds {
			if id != request.ID && other.Evidence != nil && (other.Evidence.ReceiptID == evidence.ReceiptID || other.Evidence.TransactionHash == evidence.TransactionHash) {
				return errors.New("refund funds event is already claimed")
			}
		}
		if err := s.enqueueWebhook(data, actor.Merchant, "refund.committed", request.ID); err != nil {
			return err
		}
		data.Refunds[request.ID] = request
		appendAudit(data, request.MerchantID, actor.Account, "refund.committed", request.ID, "refunded", evidence.ReceiptID, now)
		return nil
	})
	return request, err
}
