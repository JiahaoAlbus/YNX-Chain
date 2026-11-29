package consensus

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"strings"

	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
)

// policyViewArray reads every element for the original JSON validity rules,
// but retains only the number of entries a Wallet projection can accept.
// Retain slice capacity across duplicate fields as encoding/json does; the
// outer canonical check still rejects duplicates after validation.
type policyViewArray[T any] struct {
	values                   []T
	count                    int
	failureRaw               []byte
	failureStart, failureEnd int
}

func (a *policyViewArray[T]) UnmarshalJSON(raw []byte) error {
	a.count = 0
	a.failureRaw, a.failureStart, a.failureEnd = nil, 0, 0
	if bytes.Equal(raw, []byte("null")) {
		a.values = nil
		return nil
	}
	a.values = a.values[:0]
	d := json.NewDecoder(bytes.NewReader(raw))
	d.DisallowUnknownFields()
	opening, err := d.Token()
	if err != nil || opening != json.Delim('[') {
		// Let encoding/json construct its normal slice type error. The enclosing
		// decoder adds the original policy/field path just as it did before.
		var original []T
		err := json.Unmarshal(raw, &original)
		if err != nil {
			a.failureRaw, a.failureStart, a.failureEnd = raw, 0, len(raw)
		}
		return err
	}
	limit := MaxPQWalletPolicyRecords
	var zero T
	if _, ok := any(zero).(ynxauth.WalletPolicyRevocationProjection); ok {
		limit = 1
	}
	var discarded T
	for d.More() {
		start := jsonValueStart(raw, int(d.InputOffset()))
		var target *T
		if a.count < limit {
			if len(a.values) < cap(a.values) {
				a.values = a.values[:len(a.values)+1]
			} else {
				a.values = append(a.values, zero)
			}
			target = &a.values[len(a.values)-1]
		} else {
			discarded = zero
			target = &discarded
		}
		if err := d.Decode(target); err != nil {
			end := int(d.InputOffset())
			if start >= 0 && end > start && end <= len(raw) {
				a.failureRaw, a.failureStart, a.failureEnd = raw, start, end
			}
			return err
		}
		a.count++
	}
	if a.count == 0 {
		a.values = []T{}
	}
	closing, err := d.Token()
	if err != nil || closing != json.Delim(']') || d.Decode(&struct{}{}) != io.EOF {
		return errors.New("invalid PQ Wallet policy array")
	}
	return nil
}

// Decoder.InputOffset stops after a key or previous value. Skip the JSON
// separator and whitespace to find the absolute start of the next value.
func jsonValueStart(raw []byte, at int) int {
	for at < len(raw) {
		switch raw[at] {
		case ' ', '\t', '\r', '\n', ':', ',':
			at++
		default:
			return at
		}
	}
	return -1
}

// originalPolicyViewDecodeError preserves encoding/json's first error and
// byte offset without materializing oversized slices. It leaves the one bad
// element in place and replaces other policy array contents with whitespace,
// preserving every following byte offset. It runs only after bounded decode
// fails and only on complete JSON; it is not an authority or recovery path.
func originalPolicyViewDecodeError(raw []byte, field string, target []byte, failedStart, failedEnd int) (error, bool) {
	safe := bytes.Clone(raw)
	d := json.NewDecoder(bytes.NewReader(raw))
	if token, err := d.Token(); err != nil || token != json.Delim('{') {
		return nil, false
	}
	kept := false
	for d.More() {
		key, err := d.Token()
		if err != nil {
			return nil, false
		}
		name, ok := key.(string)
		if !ok {
			return nil, false
		}
		start := jsonValueStart(raw, int(d.InputOffset()))
		var value json.RawMessage
		if start < 0 || d.Decode(&value) != nil {
			return nil, false
		}
		if !strings.EqualFold(name, "policy") || len(value) == 0 || value[0] != '{' {
			continue
		}
		pd := json.NewDecoder(bytes.NewReader(value))
		if token, err := pd.Token(); err != nil || token != json.Delim('{') {
			return nil, false
		}
		for pd.More() {
			key, err := pd.Token()
			if err != nil {
				return nil, false
			}
			name, ok := key.(string)
			if !ok {
				return nil, false
			}
			innerStart := jsonValueStart(value, int(pd.InputOffset()))
			var inner json.RawMessage
			if innerStart < 0 || pd.Decode(&inner) != nil {
				return nil, false
			}
			if (!strings.EqualFold(name, "records") && !strings.EqualFold(name, "revocations")) || len(inner) < 2 || inner[0] != '[' || inner[len(inner)-1] != ']' {
				continue
			}
			absolute := start + innerStart
			for i := absolute + 1; i < absolute+len(inner)-1; i++ {
				safe[i] = ' '
			}
			if !kept && strings.EqualFold(name, field) && bytes.Equal(inner, target) && failedStart > 0 && failedEnd > failedStart && failedEnd < len(inner) {
				copy(safe[absolute+failedStart:absolute+failedEnd], raw[absolute+failedStart:absolute+failedEnd])
				kept = true
			}
		}
	}
	var value PQWalletAccountView
	original := pqWalletAccountJSON{pqWalletAccountAlias: (*pqWalletAccountAlias)(&value)}
	decoder := json.NewDecoder(bytes.NewReader(safe))
	decoder.DisallowUnknownFields()
	err := decoder.Decode(&original)
	return err, err != nil
}

type boundedPQWalletPolicyJSON struct {
	Version     string                                                    `json:"version"`
	NetworkID   string                                                    `json:"networkId"`
	EnableAt    uint64                                                    `json:"enableAt,string"`
	Records     policyViewArray[ynxauth.WalletPolicyRecordProjection]     `json:"records"`
	Revocations policyViewArray[ynxauth.WalletPolicyRevocationProjection] `json:"revocations"`
}

type boundedPQWalletAccountJSON struct {
	*pqWalletAccountAlias
	Policy *boundedPQWalletPolicyJSON `json:"policy"`
}

// A valid JSON array with more than 1,024 elements has at least 1,024 commas
// outside strings. For smaller inputs retain the exact original decoder and
// its complete error types and messages; otherwise use bounded arrays.
func smallPQWalletPolicyJSON(raw []byte) bool {
	commas, inString := 0, false
	for i := 0; i < len(raw); i++ {
		if inString {
			switch raw[i] {
			case '\\':
				i++
			case '"':
				inString = false
			}
			continue
		}
		switch raw[i] {
		case '"':
			inString = true
		case ',':
			commas++
			if commas >= MaxPQWalletPolicyRecords {
				return false
			}
		}
	}
	return !inString
}
