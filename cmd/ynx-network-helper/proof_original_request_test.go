package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/receipt"
)

const originalTransactionRequest = "YNX-CONSENSUS-TRANSACTION-PROOF-VERIFY-REQUEST/v1"

func originalProofImport(t *testing.T, s *httptest.Server, ticket, tx string, proof json.RawMessage) (int, map[string]any) {
	t.Helper()
	txJSON, err := json.Marshal(tx)
	if err != nil {
		t.Fatal(err)
	}
	body := append(append(append([]byte(`{"txId":`), txJSON...), []byte(`,"proof":`)...), proof...)
	body = append(body, '}')
	req, err := http.NewRequest(http.MethodPost, s.URL+"/api/verify", bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Origin", s.URL)
	req.Header.Set("Authorization", "Bearer "+ticket)
	req.Header.Set("Content-Type", "application/json")
	res, err := s.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var view map[string]any
	if err = json.NewDecoder(res.Body).Decode(&view); err != nil {
		t.Fatal(err)
	}
	return res.StatusCode, view
}

func TestP09ImportOriginalCoreRequest(t *testing.T) {
	_, s := fixture(t, "https://rpc.example")
	ticket := pair(t, s)
	input := json.RawMessage(`{"version":"` + originalTransactionRequest + `","expected":{"transactionHash":"` + knownTx + `"},"proof":{}}`)
	status, view := originalProofImport(t, s, ticket, knownTx, input)
	if status != 200 || view["level"] != receipt.RPCOnly || view["reason"] != "NOT_SUPPLIED" || view["nativeGrant"] != false {
		t.Fatalf("original proof file without independent context: HTTP %d %+v", status, view)
	}
}

func TestP09ImportOriginalCoreRequestBoundaries(t *testing.T) {
	h, s := fixture(t, "https://rpc.example")
	clientStore(t, h)
	ticket := pair(t, s)
	prefix := `{"version":"` + originalTransactionRequest + `",`
	for _, input := range []string{
		prefix + `"expected":{},"expected":{},"proof":{}}`,
		prefix + `"expected":{},"proof":{},"proof":{}}`,
		prefix + `"expected":{},"proof":{},"trustContext":{}}`,
		prefix + `"expected":{},"proof":{},"contextSHA256":"rpc-supplied"}`,
		prefix + `"Expected":{},"proof":{}}`,
		prefix + `"expected":null,"proof":{}}`,
		prefix + `"expected":{},"proof":[]}`,
		prefix + `"expected":{},"proof":{},"version":"` + receipt.PQCollectorVersion + `"}`,
	} {
		status, view := originalProofImport(t, s, ticket, knownTx, json.RawMessage(input))
		if status != 400 || view["error"] != "INVALID_PROOF" || view["level"] != nil {
			t.Fatalf("invalid original request accepted: HTTP %d %+v", status, view)
		}
	}
	if _, err := h.receipts.ReadList(t.Context()); err != nil {
		t.Fatal(err)
	} else if len(h.receipts.List()) != 0 {
		t.Fatal("invalid inputs mutated the original receipt store")
	}
	if status, _ := call(t, s, "/api/revoke", s.URL, ticket, nil); status != 200 {
		t.Fatal(status)
	}
	input := json.RawMessage(prefix + `"expected":{},"proof":{}}`)
	if status, view := originalProofImport(t, s, ticket, knownTx, input); status != 401 || view["error"] != "PAIRING_REQUIRED" {
		t.Fatalf("revoked original import: HTTP %d %+v", status, view)
	}
}

func TestP09OriginalRequestTransportKeepsUntrustedBytes(t *testing.T) {
	// Controlled child: it checks stdin bytes; the real CORE exercise below
	// supplies independent cryptographic and original context readback.
	dir := t.TempDir()
	writeMaterial := func(name string, raw []byte) (string, string) {
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, raw, 0500); err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(raw)
		return path, hex.EncodeToString(sum[:])
	}
	original := `{
  "version": "` + originalTransactionRequest + `",
  "expected": {"transactionHash":"` + knownTx + `"},
  "proof": {"transportMarker":"\u003c", "value":9007199254740993, "duplicate":1,"duplicate":2}
}`
	originalPath, _ := writeMaterial("original-stdin.json", []byte(original))
	target := `{"version":"YNX-CONSENSUS-TRANSACTION-PROOF-TRUST/v1","expectedTransaction":{"transactionHash":"` + knownTx + `","nativeWireHash":"0x` + strings.Repeat("a", 64) + `","index":"0","block":{"headerHeight":"19"}}}`
	contextPath, contextPin := writeMaterial("context.json", []byte(target))
	script := "#!/bin/sh\n/usr/bin/cmp - '" + originalPath + "' || exit 2\n" +
		`printf '%s\n' '{"version":"YNX-CONSENSUS-TRANSACTION-PROOF-VERIFY-RESULT/v1","code":"INVALID_REQUEST","error":"invalid complete raw Comet transaction proof transport"}'` + "\nexit 1\n"
	executable, executablePin := writeMaterial("controlled-original-verifier", []byte(script))
	v, err := receipt.OpenPQCommandVerifier(executable, executablePin, contextPath, contextPin)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = v.Close() })
	h, s := fixture(t, "https://rpc.example")
	h.pqCommand = v
	ticket := pair(t, s)
	status, view := originalProofImport(t, s, ticket, knownTx, json.RawMessage(original))
	if status != 200 || view["level"] != receipt.RPCOnly || view["reason"] != "INVALID_PROOF_REQUEST" {
		t.Fatalf("original nested duplicate/number bytes did not reach the bound process: HTTP %d %+v", status, view)
	}
}

func TestP09ImportPreservedCoreRequest(t *testing.T) {
	executable := os.Getenv("YNX_TEST_EXPIRED_PROOF_EXECUTABLE")
	contextPath := os.Getenv("YNX_TEST_EXPIRED_PROOF_CONTEXT")
	requestPath := os.Getenv("YNX_TEST_EXPIRED_PROOF_REQUEST")
	if executable == "" && contextPath == "" && requestPath == "" {
		t.Skip("preserved original isolated proof artifacts not supplied")
	}
	const contextPin = "f5a945a94dfe014d0b511462f64845c7dd6c456a1ce851ea6650e4f89bd5af6b"
	const executablePin = "3f07257316899cc753480dfb60f763ddba205d74fe31d32b74774872ec329208"
	const requestPin = "2049c278adb0b20ac337cd5481b7bc3e43d3e28a74dbc489a75b6d6a3249e5fc"
	const transaction = "0x70c2f377f8298377496b6dcd1908f177ffe073ca3fe8a613c1d3d0a055996fce"
	raw, err := os.ReadFile(requestPath)
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(raw)
	if hex.EncodeToString(sum[:]) != requestPin {
		t.Fatal("original request pin mismatch")
	}
	v, err := receipt.OpenPQCommandVerifier(executable, executablePin, contextPath, contextPin)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = v.Close() })
	h, s := fixture(t, "https://rpc.example")
	h.pqCommand = v
	ticket := pair(t, s)
	status, view := originalProofImport(t, s, ticket, transaction, raw)
	if status != 200 || view["level"] != receipt.RPCOnly || view["reason"] != "EXPIRED" || view["nativeGrant"] != false || view["abciResultVerified"] != false {
		t.Fatalf("preserved original expired proof file: HTTP %d %+v", status, view)
	}
	if view["source"] != "original-core-proof-file" {
		t.Fatalf("file was reported as another source: %+v", view)
	}
	status, view = originalProofImport(t, s, ticket, knownTx, raw)
	if status != 200 || view["level"] != receipt.RPCOnly || view["reason"] != "BAD_PROOF" {
		t.Fatalf("different queried transaction: HTTP %d %+v", status, view)
	}
	// Alter an existing, syntactically valid expected index. CORE must decide
	// against the pinned target before reaching the expired signed headers.
	changed := bytes.Replace(raw, []byte(`"index":"0"`), []byte(`"index":"1"`), 1)
	if bytes.Equal(changed, raw) {
		t.Fatal("preserved expected index form changed")
	}
	status, view = originalProofImport(t, s, ticket, transaction, changed)
	if status != 200 || view["level"] != receipt.RPCOnly || view["reason"] != "INVALID_PROOF_REQUEST" {
		t.Fatalf("changed expected statement: HTTP %d %+v", status, view)
	}
}
