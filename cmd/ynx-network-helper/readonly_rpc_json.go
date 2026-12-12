package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"unicode/utf8"
)

// Independent of route byte limits: a small JSON body may still carry many
// tokens or excessive nesting. Count keys, values and both container delimiters.
const readonlyRPCJSONMaxDepth = 64
const readonlyRPCJSONMaxTokens = 262144

var errReadonlyRPCJSON = errors.New("invalid readonly RPC JSON structure")

// Validate only syntax, structure and decoded object-key uniqueness. Do not
// materialize values, coerce numbers or re-encode the original RPC report.
// In particular, legal decimals/exponents are not governance integer fields.
func validReadonlyRPCJSON(raw []byte) bool {
	if !utf8.Valid(raw) {
		return false
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	tokens := 0
	take := func() (json.Token, error) {
		token, err := decoder.Token()
		if err != nil {
			return nil, err
		}
		tokens++
		if tokens > readonlyRPCJSONMaxTokens {
			return nil, errReadonlyRPCJSON
		}
		return token, nil
	}
	var value func(int) error
	value = func(depth int) error {
		token, err := take()
		if err != nil {
			return err
		}
		delimiter, container := token.(json.Delim)
		if !container {
			return nil
		}
		if depth >= readonlyRPCJSONMaxDepth {
			return errReadonlyRPCJSON
		}
		switch delimiter {
		case '{':
			keys := make(map[string]struct{})
			for decoder.More() {
				key, err := take()
				if err != nil {
					return err
				}
				name, ok := key.(string)
				if !ok {
					return errReadonlyRPCJSON
				}
				if _, duplicate := keys[name]; duplicate {
					return errReadonlyRPCJSON
				}
				keys[name] = struct{}{}
				if err := value(depth + 1); err != nil {
					return err
				}
			}
			closing, err := take()
			if err != nil || closing != json.Delim('}') {
				return errReadonlyRPCJSON
			}
		case '[':
			for decoder.More() {
				if err := value(depth + 1); err != nil {
					return err
				}
			}
			closing, err := take()
			if err != nil || closing != json.Delim(']') {
				return errReadonlyRPCJSON
			}
		default:
			return errReadonlyRPCJSON
		}
		return nil
	}
	if err := value(0); err != nil {
		return false
	}
	_, err := decoder.Token()
	return err == io.EOF
}
