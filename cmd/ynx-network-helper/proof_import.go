package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/receipt"
	cmtjson "github.com/cometbft/cometbft/libs/json"
)

var errInvalidProofObject = errors.New("invalid proof object")

type proofImportRequest struct {
	txID  string
	proof json.RawMessage
}

func (in *proofImportRequest) UnmarshalJSON(raw []byte) error {
	var txID, proof json.RawMessage
	err := readProofObject(raw, func(name string, value json.RawMessage) error {
		switch {
		case strings.EqualFold(name, "txId") && txID == nil:
			txID = value
		case strings.EqualFold(name, "proof") && proof == nil:
			proof = value
		default:
			return errInvalidProofObject
		}
		return nil
	})
	if err != nil {
		return err
	}
	if txID != nil {
		if err := json.Unmarshal(txID, &in.txID); err != nil {
			return err
		}
	}
	in.proof = proof
	return nil
}

func readProofObject(raw []byte, field func(string, json.RawMessage) error) error {
	if !utf8.Valid(raw) {
		return errInvalidProofObject
	}
	d := json.NewDecoder(bytes.NewReader(raw))
	if tok, err := d.Token(); err != nil || tok != json.Delim('{') {
		return errInvalidProofObject
	}
	for d.More() {
		tok, err := d.Token()
		name, ok := tok.(string)
		if err != nil || !ok {
			return errInvalidProofObject
		}
		var value json.RawMessage
		if err := d.Decode(&value); err != nil {
			return err
		}
		if err := field(name, value); err != nil {
			return err
		}
	}
	if tok, err := d.Token(); err != nil || tok != json.Delim('}') {
		return errInvalidProofObject
	}
	if _, err := d.Token(); err != io.EOF {
		return errInvalidProofObject
	}
	return nil
}

func jsonObject(raw json.RawMessage) bool {
	raw = bytes.TrimSpace(raw)
	return len(raw) > 0 && raw[0] == '{'
}

// Only versionless objects can use the original Comet codec. PQ proof bytes
// remain unchanged so the original verifier can reject ambiguous nested fields.
func importedProofVersion(raw json.RawMessage) (string, error) {
	var version string
	seen := make(map[string]json.RawMessage)
	duplicate := false
	err := readProofObject(raw, func(name string, value json.RawMessage) error {
		if strings.EqualFold(name, "version") {
			if name != "version" || seen[name] != nil || json.Unmarshal(value, &version) != nil ||
				(version != receipt.PQCollectorVersion && version != receipt.PQCommandRequestVersion) {
				return errInvalidProofObject
			}
		}
		duplicate = duplicate || seen[name] != nil
		seen[name] = value
		return nil
	})
	if err != nil {
		return "", err
	}
	switch version {
	case receipt.PQCommandRequestVersion:
		if duplicate || len(seen) != 3 || !jsonObject(seen["expected"]) || !jsonObject(seen["proof"]) {
			return "", errInvalidProofObject
		}
	case "":
		if duplicate {
			return "", errInvalidProofObject
		}
	}
	return version, nil
}

func (h *helper) verify(w http.ResponseWriter, r *http.Request) {
	var in proofImportRequest
	if !decode(w, r, &in) {
		return
	}
	if !txPattern.MatchString(in.txID) {
		denied(w, http.StatusBadRequest, "INVALID_TX_ID")
		return
	}
	version, err := importedProofVersion(in.proof)
	if err != nil {
		denied(w, http.StatusBadRequest, "INVALID_PROOF")
		return
	}
	switch version {
	case receipt.PQCommandRequestVersion:
		h.sendAuthorizedJSON(w, r, h.pqCommand.VerifyOriginalRequest(r.Context(), in.txID, in.proof))
		return
	case receipt.PQCollectorVersion:
		// Only the independently pinned original verifier may promote PQ data.
		if h.pqCommand != nil {
			h.sendAuthorizedJSON(w, r, h.pqCommand.Verify(r.Context(), in.txID, in.proof))
			return
		}
		h.sendAuthorizedJSON(w, r, receipt.VerifyPQNetworkReceipt(in.txID, nil, in.proof, h.now()))
		return
	}
	var proof receipt.ChainProof
	if err := cmtjson.Unmarshal(in.proof, &proof); err != nil {
		denied(w, http.StatusBadRequest, "INVALID_PROOF")
		return
	}
	h.sendAuthorizedJSON(w, r, receipt.VerifyNetworkReceipt(in.txID, h.anchor, proof, h.now()))
}
