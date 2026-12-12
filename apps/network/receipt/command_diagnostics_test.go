package receipt

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func writeProofDiagnosticFixture(t *testing.T, name string, data []byte) (string, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(path, data, 0500); err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(data)
	return path, hex.EncodeToString(digest[:])
}

func proofDiagnosticCollector(t *testing.T, target json.RawMessage, proof json.RawMessage) (string, []byte) {
	t.Helper()
	var expected struct {
		TransactionHash string `json:"transactionHash"`
		NativeWireHash  string `json:"nativeWireHash"`
		Index           string `json:"index"`
		Block           struct {
			Height uint64 `json:"headerHeight,string"`
		} `json:"block"`
	}
	var index uint32
	if err := json.Unmarshal(target, &expected); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(expected.Index), &index); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(pqCollector{
		Version: PQCollectorVersion, Source: "public-diagnostic-fixture", Status: "observed",
		NativeTransactionHash: expected.NativeWireHash, ABCITransactionHash: expected.TransactionHash,
		ExecutionHeight: expected.Block.Height, CometIndex: &index, Proof: proof,
	})
	if err != nil {
		t.Fatal(err)
	}
	return expected.TransactionHash, raw
}

func assertProofDiagnostic(t *testing.T, view PQProofView, want string) {
	t.Helper()
	if view.Level != RPCOnly || view.Reason != want || view.NativeGrant || view.FundsVerified || view.ABCIResultVerified || view.SelectedMemberResultVerified {
		t.Fatalf("want RPC_ONLY/%s without effects, got %+v", want, view)
	}
	if strings.Contains(view.Detail, "opaque original failure") {
		t.Fatalf("raw original error escaped in detail: %q", view.Detail)
	}
}

func TestPQCommandActionableFailure(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("controlled shell fixture requires Unix")
	}
	target := json.RawMessage(`{"transactionHash":"` + strings.Repeat("a", 64) + `","nativeWireHash":"` + strings.Repeat("b", 64) + `","index":"0","block":{"headerHeight":"12"}}`)
	txID, collector := proofDiagnosticCollector(t, target, json.RawMessage(`{}`))
	contextPath, contextPin := writeProofDiagnosticFixture(t, "public-context.json", []byte(`{"version":"YNX-CONSENSUS-TRANSACTION-PROOF-TRUST/v1","expectedTransaction":`+string(target)+`}`))
	const prefix = `{"version":"YNX-CONSENSUS-TRANSACTION-PROOF-VERIFY-RESULT/v1",`
	const expired = prefix + `"code":"PROOF_REJECTED","error":"expired_trust: trusted header has expired at the independently supplied local time"}`
	const contextInvalid = prefix + `"code":"TRUST_CONTEXT_INVALID","error":"independently pinned transaction trust context did not validate"}`
	const sourceInvalid = prefix + `"code":"TRUST_SOURCE_INVALID","error":"original committed source or independently pinned trusted light block did not validate"}`
	const requestInvalid = prefix + `"code":"INVALID_REQUEST","error":"invalid complete raw Comet transaction proof transport"}`
	tests := []struct {
		name, stdout, tail, want string
	}{
		{"expired pinned command", expired, "exit 1", "EXPIRED"},
		{"context invalid", contextInvalid, "exit 1", "TRUST_CONTEXT_INVALID"},
		{"local clock unavailable", prefix + `"code":"TRUST_CONTEXT_INVALID","error":"local verifier clock is unavailable"}`, "exit 1", "TRUST_CLOCK_UNAVAILABLE"},
		{"source invalid", sourceInvalid, "exit 1", "TRUST_SOURCE_INVALID"},
		{"request invalid", requestInvalid, "exit 1", "INVALID_PROOF_REQUEST"},
		{"generic rejection", prefix + `"code":"PROOF_REJECTED","error":"anchor_mismatch: opaque original failure"}`, "exit 1", "BAD_PROOF"},
		{"unstructured older command", "no structured response", "exit 1", "BAD_PROOF"},
		{"wrong version", strings.Replace(expired, "RESULT/v1", "RESULT/v2", 1), "exit 1", "BAD_PROOF"},
		{"forged reason", strings.Replace(expired, "PROOF_REJECTED", "TRUST_CONTEXT_INVALID", 1), "exit 1", "BAD_PROOF"},
		{"forged detail", prefix + `"code":"TRUST_CONTEXT_INVALID","error":"opaque original failure"}`, "exit 1", "BAD_PROOF"},
		{"unknown code", strings.Replace(expired, "PROOF_REJECTED", "UNRECOGNIZED", 1), "exit 1", "BAD_PROOF"},
		{"duplicate code", strings.TrimSuffix(expired, "}") + `,"code":"PROOF_REJECTED"}`, "exit 1", "BAD_PROOF"},
		{"null error", prefix + `"code":"TRUST_SOURCE_INVALID","error":null}`, "exit 1", "BAD_PROOF"},
		{"extra result", strings.TrimSuffix(expired, "}") + `,"result":null}`, "exit 1", "BAD_PROOF"},
		{"trailing document", expired + ` {}`, "exit 1", "BAD_PROOF"},
		{"wrong stdout", "prefix " + expired, "exit 1", "BAD_PROOF"},
		{"diagnostic on stderr", "", "printf '%s' '" + expired + "' >&2; exit 1", "BAD_PROOF"},
		{"different process exit", expired, "exit 2", "BAD_PROOF"},
		{"exit success", expired, "exit 0", "BAD_PROOF"},
		{"truncated object", expired[:len(expired)-1], "exit 1", "BAD_PROOF"},
		{"output bound", expired, "exec /bin/dd if=/dev/zero bs=1048576 count=5", "BAD_PROOF"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			script := "#!/bin/sh\n/bin/cat >/dev/null\nprintf '%s' '" + tt.stdout + "'\n" + tt.tail + "\n"
			path, pin := writeProofDiagnosticFixture(t, "controlled-original-verifier", []byte(script))
			verifier, err := OpenPQCommandVerifier(path, pin, contextPath, contextPin)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = verifier.Close() })
			assertProofDiagnostic(t, verifier.Verify(context.Background(), txID, collector), tt.want)
		})
	}
	t.Run("RPC did not supply a command result", func(t *testing.T) {
		_, raw := proofDiagnosticCollector(t, target, json.RawMessage(expired))
		assertProofDiagnostic(t, (*PQCommandVerifier)(nil).Verify(context.Background(), txID, raw), "NOT_SUPPLIED")
	})
	t.Run("captured command replaced", func(t *testing.T) {
		path, pin := writeProofDiagnosticFixture(t, "controlled-original-verifier", []byte("#!/bin/sh\nexit 1\n"))
		verifier, err := OpenPQCommandVerifier(path, pin, contextPath, contextPin)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = verifier.Close() })
		replacement := filepath.Join(verifier.dir, "replacement")
		script := "#!/bin/sh\nprintf '%s' '" + expired + "'\nexit 1\n"
		if err = os.WriteFile(replacement, []byte(script), 0500); err != nil {
			t.Fatal(err)
		}
		if err = os.Rename(replacement, verifier.executable); err != nil {
			t.Fatal(err)
		}
		view := verifier.Verify(context.Background(), txID, collector)
		assertProofDiagnostic(t, view, "BAD_PROOF")
		if !strings.Contains(view.Detail, "已变化") {
			t.Fatalf("replacement did not trigger the custody check: %+v", view)
		}
	})
	t.Run("canceled", func(t *testing.T) {
		path, pin := writeProofDiagnosticFixture(t, "controlled-original-verifier", []byte("#!/bin/sh\nexit 1\n"))
		verifier, err := OpenPQCommandVerifier(path, pin, contextPath, contextPin)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = verifier.Close() })
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		assertProofDiagnostic(t, verifier.Verify(ctx, txID, collector), "CANCELLED")
	})
}

// Optional evidence replay uses the already captured original verifier, public
// proof and independently known pins. The local clock remains unchanged.
func TestPQCommandPreservedExpiredContext(t *testing.T) {
	executable := os.Getenv("YNX_TEST_EXPIRED_PROOF_EXECUTABLE")
	contextPath := os.Getenv("YNX_TEST_EXPIRED_PROOF_CONTEXT")
	requestPath := os.Getenv("YNX_TEST_EXPIRED_PROOF_REQUEST")
	if executable == "" && contextPath == "" && requestPath == "" {
		t.Skip("existing original isolated proof artifacts not supplied")
	}
	const executablePin = "3f07257316899cc753480dfb60f763ddba205d74fe31d32b74774872ec329208"
	const contextPin = "f5a945a94dfe014d0b511462f64845c7dd6c456a1ce851ea6650e4f89bd5af6b"
	const requestPin = "2049c278adb0b20ac337cd5481b7bc3e43d3e28a74dbc489a75b6d6a3249e5fc"
	raw, err := pinnedPublicFile(requestPath, requestPin, 4<<20)
	if err != nil {
		t.Fatal(err)
	}
	var input struct {
		Expected json.RawMessage `json:"expected"`
		Proof    json.RawMessage `json:"proof"`
	}
	if err = json.Unmarshal(raw, &input); err != nil {
		t.Fatal(err)
	}
	txID, collector := proofDiagnosticCollector(t, input.Expected, input.Proof)
	verifier, err := OpenPQCommandVerifier(executable, executablePin, contextPath, contextPin)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = verifier.Close() })
	assertProofDiagnostic(t, verifier.Verify(context.Background(), txID, collector), "EXPIRED")
}
