package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	abci "github.com/cometbft/cometbft/abci/types"
	cmtjson "github.com/cometbft/cometbft/libs/json"
)

func TestReadPQWholeAccountBindsGenesisOwnerAndHeight(t *testing.T) {
	wire := signedWholeFixture(t, ynxauth.TransactionPurpose)
	path := filepath.Join(t.TempDir(), "signed-whole.wire")
	if err := os.WriteFile(path, wire, 0600); err != nil {
		t.Fatal(err)
	}
	payload, err := consensus.EncodePQTransaction(consensus.PQWholeType, wire)
	if err != nil {
		t.Fatal(err)
	}
	const owner = "0x0000000000000000000000000000000000000001"
	const height = 20
	for _, tc := range []struct {
		name, genesis, accountAddress, wantError string
		accountHeight                            int64
	}{
		{"matching", strings.Repeat("37", 32), owner, "", height},
		{"bound-absence", strings.Repeat("37", 32), owner, "", height},
		{"unbound-absence", strings.Repeat("37", 32), owner, "decode", height},
		{"absence-different-chain", strings.Repeat("38", 32), owner, "does not match", height},
		{"absence-different-owner", strings.Repeat("37", 32), "0x0000000000000000000000000000000000000002", "original Whole owner", height},
		{"absence-different-height", strings.Repeat("37", 32), owner, "invalid pinned identity", height + 1},
		{"absence-with-values", strings.Repeat("37", 32), owner, "contains account values", height},
		{"absence-with-wrong-code", strings.Repeat("37", 32), owner, "account status", height},
		{"different-chain", strings.Repeat("38", 32), owner, "does not match", height},
		{"different-owner", strings.Repeat("37", 32), "0x0000000000000000000000000000000000000002", "original Whole owner", height},
		{"advanced-height", strings.Repeat("37", 32), owner, "invalid pinned identity", height + 1},
		{"missing-nonce", strings.Repeat("37", 32), owner, "committed snapshot", height},
		{"legacy-split-snapshot", strings.Repeat("37", 32), owner, "ABCI code 1", height},
		{"http-unavailable", strings.Repeat("37", 32), owner, "503 Service Unavailable", height},
	} {
		t.Run(tc.name, func(t *testing.T) {
			identity := consensus.PQWalletIdentityView{
				Version: consensus.PQWalletIdentityVersion, Source: "configured-abci-bootstrap", RecordsView: "committed", HashAlgorithm: "sha256",
				NativeChainID: 6423, NativeGenesisHash: tc.genesis, CometChainID: "ynx_6423-1",
				CometGenesisSHA256: strings.Repeat("01", 32), MigrationStateHash: strings.Repeat("02", 32),
				MigrationHeight: 1, InitialHeight: 2, CurrentStateHeight: height, CurrentStateAppHash: strings.Repeat("03", 32),
			}
			identityJSON, err := json.Marshal(identity)
			if err != nil {
				t.Fatal(err)
			}
			balance, nonce := int64(991), uint64(2)
			account := consensus.PQWalletNativeAccountView{Identity: identity, Owner: tc.accountAddress, Balance: &balance, Nonce: &nonce}
			if tc.name == "bound-absence" || tc.name == "unbound-absence" || strings.HasPrefix(tc.name, "absence-") {
				account.Absent = true
				if tc.name != "absence-with-values" {
					account.Balance, account.Nonce = nil, nil
				}
			}
			if tc.name == "missing-nonce" {
				account.Nonce = nil
			}
			accountJSON, err := json.Marshal(account)
			if err != nil {
				t.Fatal(err)
			}
			var calls atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				count := calls.Add(1)
				var request struct {
					ID     json.RawMessage
					Method string
					Params struct{ Path string }
				}
				if err := json.NewDecoder(r.Body).Decode(&request); err != nil || request.Method != "abci_query" {
					t.Errorf("unexpected request method %q: %v", request.Method, err)
					http.Error(w, "unexpected method", http.StatusBadRequest)
					return
				}
				var response abci.ResponseQuery
				switch {
				case request.Params.Path == consensus.PQWalletNativeAccountPath+owner:
					response = abci.ResponseQuery{Height: tc.accountHeight, Key: []byte(owner), Value: accountJSON}
					if account.Absent && tc.name != "absence-with-wrong-code" {
						response.Code, response.Log = consensus.PQWalletNativeAccountAbsentCode, consensus.PQWalletNativeAccountAbsentLog
					}
					if tc.name == "unbound-absence" {
						response.Key, response.Value = nil, nil
					}
					if tc.name == "legacy-split-snapshot" {
						response = abci.ResponseQuery{Height: height, Code: 1, Log: "supported query paths include migration, state, accounts"}
					}
				case tc.name == "legacy-split-snapshot" && request.Params.Path == consensus.PQWalletIdentityPath:
					response = abci.ResponseQuery{Height: height, Value: identityJSON}
				case tc.name == "legacy-split-snapshot" && request.Params.Path == "/accounts/"+owner:
					// The legacy pair can serve replies from different snapshots at the same height.
					legacyJSON, _ := json.Marshal(map[string]any{"address": owner, "balance": 770, "nonce": 6})
					response = abci.ResponseQuery{Height: height, Key: []byte(owner), Value: legacyJSON}
				default:
					t.Errorf("unexpected query %d to %q", count, request.Params.Path)
					http.Error(w, "unexpected path", http.StatusBadRequest)
					return
				}
				result, err := cmtjson.Marshal(struct {
					Response abci.ResponseQuery `json:"response"`
				}{Response: response})
				if err != nil {
					t.Error(err)
					http.Error(w, "encode failure", http.StatusInternalServerError)
					return
				}
				if tc.name == "http-unavailable" {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusServiceUnavailable)
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": json.RawMessage(result)})
			}))
			defer server.Close()
			var output bytes.Buffer
			err = runReadPQWholeAccount([]string{"-wire", path, "-rpc", server.URL}, &output, io.Discard)
			var observation pqWholeAccountObservation
			if decodeErr := json.Unmarshal(output.Bytes(), &observation); decodeErr != nil {
				t.Fatalf("decode account observation: %v, command: %v", decodeErr, err)
			}
			if observation.Owner != owner || observation.BatchHash != consensus.SignedTransactionHash(wire) ||
				observation.ABCITransactionHash != consensus.SignedTransactionHash(payload) || calls.Load() != 1 {
				t.Fatal("read-only command changed original identities or made unexpected requests")
			}
			if tc.name == "bound-absence" {
				if err == nil || observation.Status != "absent" || observation.Account != nil ||
					observation.Absence == nil || observation.Absence.Height != height ||
					observation.Absence.AppHash != identity.CurrentStateAppHash {
					t.Fatalf("identity-bound absence was not reported: JSON=%s error=%v", output.Bytes(), err)
				}
				return
			}
			if tc.wantError != "" {
				if err == nil || !strings.Contains(err.Error(), tc.wantError) || observation.Status != "unknown" || observation.Account != nil || observation.Absence != nil {
					t.Fatalf("unbound observation was accepted: JSON=%s error=%v", output.Bytes(), err)
				}
				return
			}
			want := pqWholeAccountSnapshot{Height: height, AppHash: identity.CurrentStateAppHash, Balance: 991, Nonce: 2}
			if err != nil || observation.Status != "observed" || observation.Absence != nil || observation.Account == nil || *observation.Account != want {
				t.Fatalf("wrong committed observation: %+v %v", observation, err)
			}
		})
	}
}

func TestReadPQWholeAccountCLIReportsUnknownWithInvalidRPC(t *testing.T) {
	binary := wholeAttemptTestBinary(t)
	wire := signedWholeFixture(t, ynxauth.TransactionPurpose)
	directory := t.TempDir()
	wirePath := filepath.Join(directory, "public-fixture.wire")
	if err := os.WriteFile(wirePath, wire, 0600); err != nil {
		t.Fatal(err)
	}
	payload, err := consensus.EncodePQTransaction(consensus.PQWholeType, wire)
	if err != nil {
		t.Fatal(err)
	}
	const invalidRPC = "comet.invalid/rpc"
	const rpcError = "-rpc must be an HTTP or HTTPS Comet URL without credentials or a fragment"
	for _, tc := range []struct {
		name, path, errorText string
		wantReceipt           bool
	}{
		{"available-original", wirePath, rpcError, true},
		{"unavailable-original", filepath.Join(directory, "missing.wire"), "stat signed Whole", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
			defer cancel()
			command := exec.CommandContext(ctx, binary, "read-pq-whole-account", "-wire", tc.path, "-rpc", invalidRPC)
			command.Env = []string{}
			var diagnostics bytes.Buffer
			command.Stderr = &diagnostics
			stdout, err := command.Output()
			var exit *exec.ExitError
			if !errors.As(err, &exit) || exit.ExitCode() != 1 || !strings.HasPrefix(diagnostics.String(), rpcError+"\n") ||
				!strings.Contains(diagnostics.String(), tc.errorText) {
				t.Fatalf("expected original refusal and exit 1: stdout=%s stderr=%q error=%v", stdout, diagnostics.String(), err)
			}
			if !tc.wantReceipt {
				if len(stdout) != 0 {
					t.Fatalf("reported an identity without the original: %s", stdout)
				}
				return
			}
			want := pqWholeAccountObservation{
				Schema: "ynx-consensus-pq-whole-account/v1", Status: "unknown",
				Owner: "0x0000000000000000000000000000000000000001", Error: rpcError,
				BatchHash: consensus.SignedTransactionHash(wire), ABCITransactionHash: consensus.SignedTransactionHash(payload),
			}
			var got pqWholeAccountObservation
			if err := json.Unmarshal(stdout, &got); err != nil || got != want {
				t.Fatalf("missing original-bound UNKNOWN receipt: stdout=%q stderr=%q decode=%v", stdout, diagnostics.String(), err)
			}
		})
	}
	if saved, err := os.ReadFile(wirePath); err != nil || !bytes.Equal(saved, wire) {
		t.Fatalf("read changed the signed fixture: %v", err)
	}
}
