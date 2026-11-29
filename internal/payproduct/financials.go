package payproduct

import "errors"

var errOriginalRefundEvidence = errors.New("original refund evidence requires reconciliation")
var errOriginalPaymentEvidence = errors.New("original payment evidence requires reconciliation")
var errMerchantTotals = errors.New("merchant totals require reconciliation")

func validateOriginalPaymentEvidence(invoice Invoice) error {
	settlement := invoice.Settlement
	if settlement == nil || settlement.InvoiceID != invoice.ID || settlement.CentralInvoiceID != invoice.CentralID || settlement.IntentID != invoice.IntentID || settlement.Amount != invoice.Amount || settlement.Asset != invoice.Asset || settlement.ChainID != invoice.Network || settlement.PayoutAddress != invoice.PayoutAddress || settlement.Payee != invoice.PayoutAddress || settlement.Status != "committed" || settlement.Finality != "committed" || settlement.Source != "authoritative-central-pay-api" || settlement.Confidence != "authoritative" || settlement.BlockNumber == 0 || !identifierRE.MatchString(settlement.ReceiptID) || settlement.ID != settlement.ReceiptID || !walletTxPattern.MatchString(settlement.TransactionHash) || !walletDigestPattern.MatchString(settlement.AuditHash) || settlement.CommittedAt.IsZero() || settlement.SourceAsOf.IsZero() || settlement.SourceVersion <= 0 {
		return errOriginalPaymentEvidence
	}
	return nil
}

type PaymentFinancials struct {
	Asset             string `json:"asset"`
	InvoicePrincipal  int64  `json:"invoicePrincipal"`
	PaidPrincipal     int64  `json:"paidPrincipal"`
	RefundedPrincipal int64  `json:"refundedPrincipal"`
	NetPrincipal      int64  `json:"netPrincipal"`
	NetworkFeeQuoted  int64  `json:"networkFeeQuoted"`
	ActualFeeKnown    bool   `json:"actualFeeKnown"`
	RefundStatus      string `json:"refundStatus"`
}

func paymentFinancials(data Snapshot, invoice Invoice) (PaymentFinancials, error) {
	out := PaymentFinancials{Asset: invoice.Asset, InvoicePrincipal: invoice.Amount, NetworkFeeQuoted: invoice.Fee, RefundStatus: "none"}
	if invoice.Settlement == nil {
		for _, refund := range data.Refunds {
			if refund.InvoiceID == invoice.ID && (refund.Status == "unknown" || refund.Status == "submitted" || refund.Status == "refunded") {
				return PaymentFinancials{}, errors.New("original refund invoice requires reconciliation")
			}
		}
		return out, nil
	}
	if err := validateOriginalPaymentEvidence(invoice); err != nil {
		return PaymentFinancials{}, err
	}
	out.PaidPrincipal = invoice.Settlement.Amount
	unconfirmed := false
	receipts := make(map[string]int)
	transactions := make(map[string]int)
	for _, candidate := range data.Refunds {
		if candidate.Evidence != nil {
			if candidate.Evidence.ReceiptID != "" {
				receipts[candidate.Evidence.ReceiptID]++
			}
			if candidate.Evidence.TransactionHash != "" {
				transactions[candidate.Evidence.TransactionHash]++
			}
		}
	}
	for refundID, refund := range data.Refunds {
		if refund.InvoiceID != invoice.ID {
			continue
		}
		if refund.Status == "unknown" || refund.Status == "submitted" || (refund.Status == "refunded" && refund.Evidence == nil) {
			unconfirmed = true
			continue
		}
		if refund.Status != "refunded" {
			continue
		}
		evidence := refund.Evidence
		merchant, ok := data.Merchants[invoice.MerchantID]
		if !ok || refund.ID != refundID || refund.MerchantID != invoice.MerchantID || refund.Payer != invoice.Settlement.Payer || evidence.ID != refund.CentralRefundID || evidence.ID == "" || evidence.RequestID != refund.ID || evidence.InvoiceID != invoice.CentralID || evidence.IntentID != invoice.IntentID || evidence.ChainID != invoice.Network || evidence.MerchantID != merchant.CentralMerchantID || evidence.MerchantAccount != refund.ApprovedBy || evidence.Payer != refund.Payer || evidence.Amount != refund.Amount || evidence.Asset != invoice.Asset || evidence.TransactionHash != refund.RefundTransactionHash || evidence.Status != "refunded" || evidence.Finality != "committed" || evidence.Confidence != "authoritative" || evidence.Source != "authoritative-central-pay-api" || evidence.BlockNumber == 0 || !identifierRE.MatchString(evidence.ReceiptID) || !walletTxPattern.MatchString(evidence.TransactionHash) || !walletDigestPattern.MatchString(evidence.AuditHash) || evidence.CommittedAt.IsZero() || evidence.SourceAsOf.IsZero() || evidence.SourceVersion <= 0 || receipts[evidence.ReceiptID] != 1 || transactions[evidence.TransactionHash] != 1 {
			return PaymentFinancials{}, errOriginalRefundEvidence
		}
		if refund.Amount <= 0 || refund.Amount > out.PaidPrincipal-out.RefundedPrincipal {
			return PaymentFinancials{}, errors.New("original refund totals require reconciliation")
		}
		out.RefundedPrincipal += refund.Amount
	}
	out.NetPrincipal = out.PaidPrincipal - out.RefundedPrincipal
	if out.RefundedPrincipal > 0 {
		out.RefundStatus = "partial_refund"
	}
	if out.PaidPrincipal > 0 && out.RefundedPrincipal == out.PaidPrincipal {
		out.RefundStatus = "refunded"
	}
	if unconfirmed {
		out.RefundStatus = "unknown"
	}
	return out, nil
}
