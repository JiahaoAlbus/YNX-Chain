package main

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
)

func signedWholeFixture(t *testing.T, purpose string) []byte {
	t.Helper()
	key, _, err := ynxbatch.KeyGen()
	if err != nil {
		t.Fatal(err)
	}
	defer key.Destroy()
	network := bytes.Repeat([]byte{0x37}, 32)
	const owner = "0x0000000000000000000000000000000000000001"
	const recipient = "0x0000000000000000000000000000000000000002"
	messages := make([][]byte, 2)
	for i := range messages {
		messages[i], err = (ynxauth.Transfer{ChainID: network, NativeChainID: 6423, From: owner, To: recipient,
			Amount: 7, Fee: 1, Nonce: uint64(i + 2)}).SigningBytes()
		if err != nil {
			t.Fatal(err)
		}
	}
	batch, err := ynxbatch.BatchSign(key, ynxbatch.Metadata{ChainID: network, Owner: owner, Purpose: purpose}, messages, ynxbatch.SignOptions{Optimized: true})
	if err != nil {
		t.Fatal(err)
	}
	defer batch.Discard()
	wire, err := batch.WholeWire()
	if err != nil {
		t.Fatal(err)
	}
	return wire
}

func TestWrapPQWholePreservesSignedWireAndReportsBothIdentities(t *testing.T) {
	wire := signedWholeFixture(t, ynxauth.TransactionPurpose)
	path := filepath.Join(t.TempDir(), "signed-whole.wire")
	if err := os.WriteFile(path, wire, 0600); err != nil {
		t.Fatal(err)
	}
	var raw, encoded bytes.Buffer
	if err := runWrapPQWhole([]string{"-wire", path}, &raw, io.Discard); err != nil {
		t.Fatal(err)
	}
	envelope, original, err := consensus.DecodePQTransaction(raw.Bytes())
	if err != nil || envelope.Type != consensus.PQWholeType || !bytes.Equal(original, wire) {
		t.Fatalf("unexpected original wire after wrapping: %v", err)
	}
	if err := runWrapPQWhole([]string{"-wire", path, "-format", "json"}, &encoded, io.Discard); err != nil {
		t.Fatal(err)
	}
	var result pqWholeEnvelopeOutput
	if err := json.Unmarshal(encoded.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result.Schema != "ynx-consensus-pq-whole-envelope/v1" || result.Envelope != consensus.PQWholeType ||
		result.Members != 2 || result.PayloadHex != "0x"+hex.EncodeToString(raw.Bytes()) ||
		result.BatchHash != consensus.SignedTransactionHash(wire) ||
		result.ABCITransactionHash != consensus.SignedTransactionHash(raw.Bytes()) || result.BatchHash == result.ABCITransactionHash {
		t.Fatal("JSON lost the original payload, member count or distinct identities")
	}
	current, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(current, wire) {
		t.Fatalf("wrapper changed the signed input file: %v", err)
	}
}

func TestWrapPQWholeRejectsInvalidInputWithoutOutput(t *testing.T) {
	dir := t.TempDir()
	malformed := filepath.Join(dir, "malformed.wire")
	wrongPurpose := filepath.Join(dir, "migration.wire")
	oversize := filepath.Join(dir, "oversized.wire")
	if err := os.WriteFile(malformed, []byte("incomplete wire"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(wrongPurpose, signedWholeFixture(t, ynxauth.MigrationPurpose), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(oversize, nil, 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Truncate(oversize, int64(chain.MaxPQBatchBytes)+1); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name string
		args []string
	}{
		{"missing-wire", nil},
		{"directory", []string{"-wire", dir}},
		{"oversize", []string{"-wire", oversize}},
		{"malformed", []string{"-wire", malformed}},
		{"wrong-purpose", []string{"-wire", wrongPurpose}},
		{"invalid-format", []string{"-wire", wrongPurpose, "-format", "text"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var output bytes.Buffer
			if err := runWrapPQWhole(tc.args, &output, io.Discard); err == nil || output.Len() != 0 {
				t.Fatal("invalid input produced a partial or usable envelope")
			}
		})
	}
}
