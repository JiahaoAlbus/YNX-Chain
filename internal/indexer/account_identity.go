package indexer

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"strings"
	"unicode/utf8"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
)

const exactAccountHelperCursorPrefix = "account-exact-v1."

type exactAccountHelperCursor struct {
	Account string `json:"account"`
	After   string `json:"after"`
}

// The exported in-process helper has no signing key. Its cursor only binds
// pagination semantics to the requested identity; it is not an authorization
// token. HTTP uses the separately authenticated snapshot cursor instead.
func encodeExactAccountHelperCursor(account, after string) (string, error) {
	if account == "" || after == "" {
		return "", errors.New("account cursor requires an identity and position")
	}
	if !utf8.ValidString(account) || !utf8.ValidString(after) {
		return "", errors.New("account cursor identity and position must be valid UTF-8")
	}
	raw, err := json.Marshal(exactAccountHelperCursor{Account: account, After: after})
	if err != nil {
		return "", err
	}
	value := exactAccountHelperCursorPrefix + base64.RawURLEncoding.EncodeToString(raw)
	if len(value) > maximumCursorLen {
		return "", errors.New("account cursor exceeds maximum length")
	}
	return value, nil
}

func decodeExactAccountHelperCursor(value, account string) (string, error) {
	invalid := errors.New("account cursor is invalid or expired; restart pagination")
	if len(value) > maximumCursorLen || !strings.HasPrefix(value, exactAccountHelperCursorPrefix) {
		return "", invalid
	}
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(value, exactAccountHelperCursorPrefix))
	if err != nil {
		return "", invalid
	}
	var cursor exactAccountHelperCursor
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&cursor) != nil || decoder.Decode(&struct{}{}) != io.EOF || cursor.Account != account || cursor.After == "" {
		return "", invalid
	}
	canonical, err := encodeExactAccountHelperCursor(cursor.Account, cursor.After)
	if err != nil || canonical != value {
		return "", invalid
	}
	return cursor.After, nil
}

// Match the original account API: normal wallet addresses have one canonical
// hex identity; other historical identifiers remain exact after input trim.
// Never normalize transaction fields: historical ledger keys are exact bytes.
func indexedAccountIdentity(value string) (string, error) {
	value = strings.TrimSpace(value)
	lower := strings.ToLower(value)
	if strings.HasPrefix(lower, accountaddress.HRP+"1") || strings.HasPrefix(lower, "0x") {
		return accountaddress.Normalize(value)
	}
	return value, nil
}
