package commerce

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
)

// This specific rejection is issued only after the original idempotency check
// found no applied action and the order failed its in-transaction comparison.
var ErrOrderReviewChanged = fmt.Errorf("%w: ORDER_REVIEW_CHANGED", ErrConflict)

// This token is a comparison of the server's own order projection, not an
// authorization or a client-supplied order. The same encoding is used under
// the Store lock immediately before an original transition is applied.
func buyerOrderReviewToken(value any) (string, error) {
	raw, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	var object map[string]any
	if err = d.Decode(&object); err != nil || object == nil {
		return "", errors.New("original order projection required")
	}
	delete(object, "ReviewToken")
	delete(object, "WalletBuyer")
	canonical, err := json.Marshal(object)
	if err != nil {
		return "", err
	}
	hash := sha256.Sum256(append([]byte("YNX_SHOP_BUYER_ORDER_REVIEW_V1\n"), canonical...))
	return hex.EncodeToString(hash[:]), nil
}

// Only the existing authenticated Buyer order reads receive a token. Other
// product data and arbitrary nested objects cannot create one.
func attachBuyerReviewTokens(method, pattern string, value any) error {
	if method != http.MethodGet {
		return nil
	}
	attach := func(value any) error {
		order, ok := value.(map[string]any)
		if !ok {
			return errors.New("original order projection required")
		}
		token, err := buyerOrderReviewToken(order)
		if err != nil {
			return err
		}
		order["ReviewToken"] = token
		return nil
	}
	switch pattern {
	case "GET /api/orders":
		root, ok := value.(map[string]any)
		if !ok {
			return errors.New("original order list required")
		}
		orders, ok := root["orders"].([]any)
		if !ok {
			return errors.New("original order list required")
		}
		for _, order := range orders {
			if err := attach(order); err != nil {
				return err
			}
		}
	case "GET /api/orders/{id}":
		return attach(value)
	}
	return nil
}

func validBuyerOrderReviewToken(token string) bool {
	if len(token) != 64 || strings.ToLower(token) != token {
		return false
	}
	_, err := hex.DecodeString(token)
	return err == nil
}
