package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	abci "github.com/cometbft/cometbft/abci/types"
	cmtbytes "github.com/cometbft/cometbft/libs/bytes"
	cmtjson "github.com/cometbft/cometbft/libs/json"
	rpctypes "github.com/cometbft/cometbft/rpc/core/types"
	cmttypes "github.com/cometbft/cometbft/types"
)

func TestSubmitPQWholePreservesOneAttemptAndOfflineRecovery(t *testing.T) {
	wire := signedWholeFixture(t, ynxauth.TransactionPurpose)
	wirePath := filepath.Join(t.TempDir(), "signed-whole.wire")
	if err := os.WriteFile(wirePath, wire, 0600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, status   string
		code           uint32
		wantBroadcasts int32
	}{
		{"accepted", "checktx_accepted", 0, 1},
		{"routed-accepted", "checktx_accepted", 0, 1},
		{"rejected", "checktx_rejected", 17, 1},
		{"lost-response", "unknown", 0, 1},
		{"broadcast-http-unavailable", "unknown", 0, 1},
		{"different-hash", "unknown", 0, 1},
		{"missing-code", "unknown", 0, 1},
		{"null-code", "unknown", 0, 1},
		{"different-genesis", "", 0, 0},
		{"identity-http-unavailable", "", 0, 0},
		{"directory-unavailable", "", 0, 0},
		{"outcome-conflict", "unknown", 0, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			wantQueries := int32(1)
			if tc.name == "directory-unavailable" {
				dir = filepath.Join(dir, "missing")
				wantQueries = 0
			}
			original, payload, savedPath, err := originalWholeAttempt(wirePath, dir)
			if err != nil {
				t.Fatal(err)
			}
			genesis := original.NativeGenesisHash
			if tc.name == "different-genesis" {
				genesis = strings.Repeat("38", 32)
			}
			identity, err := json.Marshal(consensus.PQWalletIdentityView{
				Version: consensus.PQWalletIdentityVersion, Source: "configured-abci-bootstrap", RecordsView: "committed", HashAlgorithm: "sha256",
				NativeChainID: 6423, NativeGenesisHash: genesis, CometChainID: "ynx_6423-1",
				CometGenesisSHA256: strings.Repeat("01", 32), MigrationStateHash: strings.Repeat("02", 32),
				MigrationHeight: 1, InitialHeight: 2, CurrentStateHeight: 20, CurrentStateAppHash: strings.Repeat("03", 32),
			})
			if err != nil {
				t.Fatal(err)
			}
			var queries, broadcasts atomic.Int32
			var conflictingOutcome []byte
			outcomePath := filepath.Join(dir, wholeAttemptOutcomeName(filepath.Base(savedPath)))
			if tc.name == "outcome-conflict" {
				conflict := original
				conflict.AttemptID, conflict.Status, conflict.Error, conflict.CheckTxCode = "different-attempt", "checktx_accepted", "", new(uint32)
				conflictingOutcome, err = json.Marshal(conflict)
				if err != nil {
					t.Fatal(err)
				}
			}
			wantPath, wantQuery := "/", ""
			if tc.name == "routed-accepted" {
				wantPath, wantQuery = "/comet/rpc", "network=local&label=a%2Fb&label=c+d"
			}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != wantPath || r.URL.RawQuery != wantQuery {
					t.Errorf("RPC request changed the configured path or selector: %q %q", r.URL.Path, r.URL.RawQuery)
					http.NotFound(w, r)
					return
				}
				var request struct {
					ID     json.RawMessage
					Method string
					Params struct {
						Path string
						Tx   []byte
					}
				}
				if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
					t.Error(err)
					http.Error(w, "invalid request", http.StatusBadRequest)
					return
				}
				var result any
				switch request.Method {
				case "abci_query":
					queries.Add(1)
					if request.Params.Path != consensus.PQWalletIdentityPath {
						t.Errorf("unexpected query path %q", request.Params.Path)
					}
					result = rpctypes.ResultABCIQuery{Response: abci.ResponseQuery{Height: 20, Value: identity}}
				case "broadcast_tx_sync":
					broadcasts.Add(1)
					if !bytes.Equal(request.Params.Tx, payload) {
						t.Error("submission changed the signed original")
					}
					raw, err := os.ReadFile(savedPath)
					var saved pqWholeAttempt
					if err != nil || json.Unmarshal(raw, &saved) != nil || saved.Status != "unknown" ||
						saved.AttemptID == "" || saved.Error != original.Error {
						t.Errorf("durable original attempt missing before submit: %+v %v", saved, err)
					}
					if tc.name == "outcome-conflict" {
						if err := os.WriteFile(outcomePath, conflictingOutcome, 0600); err != nil {
							t.Error(err)
						}
					}
					if tc.name == "lost-response" {
						w.Header().Set("Content-Type", "application/json")
						w.WriteHeader(http.StatusBadGateway)
						_ = json.NewEncoder(w).Encode(map[string]any{
							"jsonrpc": "2.0", "id": request.ID,
							"error": map[string]any{"code": -32603, "message": "fixture upstream CheckTx failed"},
						})
						return
					}
					hash := cmttypes.Tx(payload).Hash()
					if tc.name == "different-hash" {
						hash = bytes.Repeat([]byte{0x18}, 32)
					}
					result = rpctypes.ResultBroadcastTx{Hash: hash, Code: tc.code, Log: "fixture CheckTx"}
					if tc.name == "missing-code" || tc.name == "null-code" {
						incomplete := struct {
							Hash cmtbytes.HexBytes `json:"hash"`
							Code json.RawMessage   `json:"code,omitempty"`
						}{Hash: hash}
						if tc.name == "null-code" {
							incomplete.Code = json.RawMessage("null")
						}
						result = incomplete
					}
				default:
					t.Errorf("unexpected RPC method %q", request.Method)
					http.Error(w, "unexpected RPC method", http.StatusBadRequest)
					return
				}
				raw, err := cmtjson.Marshal(result)
				if err != nil {
					t.Error(err)
					http.Error(w, "encode response", http.StatusInternalServerError)
					return
				}
				if (tc.name == "broadcast-http-unavailable" && request.Method == "broadcast_tx_sync") ||
					(tc.name == "identity-http-unavailable" && request.Method == "abci_query") {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusServiceUnavailable)
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": request.ID, "result": json.RawMessage(raw)})
			}))
			defer server.Close()
			endpoint := server.URL + wantPath
			if wantQuery != "" {
				endpoint += "?" + wantQuery
			}
			args := []string{"-wire", wirePath, "-rpc", endpoint, "-attempt-dir", dir}
			var output bytes.Buffer
			err = runSubmitPQWhole(args, &output, io.Discard)
			if (err == nil) != (tc.status == "checktx_accepted") || broadcasts.Load() != tc.wantBroadcasts || queries.Load() != wantQueries {
				t.Fatalf("submission returned %v with %d identity reads and %d broadcasts: %s", err, queries.Load(), broadcasts.Load(), output.Bytes())
			}
			if tc.status == "" {
				if _, err := os.Stat(savedPath); !errors.Is(err, os.ErrNotExist) || output.Len() != 0 {
					t.Fatal("preflight refusal produced a write attempt")
				}
				if tc.name == "identity-http-unavailable" && !strings.Contains(err.Error(), "503 Service Unavailable") {
					t.Fatalf("identity refusal lost the HTTP cause: %v", err)
				}
				return
			}
			if tc.name == "outcome-conflict" {
				if !errors.Is(err, os.ErrExist) {
					t.Fatalf("publication failure cause was lost: %v", err)
				}
				var observed pqWholeAttempt
				if decodeErr := json.Unmarshal(output.Bytes(), &observed); decodeErr != nil ||
					observed.Status != "unknown" || observed.RecordBinding != "unverified" ||
					observed.ABCITransactionHash != original.ABCITransactionHash || observed.BatchHash != original.BatchHash ||
					observed.NativeGenesisHash != original.NativeGenesisHash || observed.AttemptID != "" ||
					observed.CheckTxCode != nil || observed.CheckTxLog != "" ||
					!strings.Contains(observed.Error, "could not retain CheckTx outcome") {
					t.Fatalf("publication failure did not report the original UNKNOWN: %+v %v", observed, decodeErr)
				}
				after, err := os.ReadFile(outcomePath)
				if err != nil || !bytes.Equal(after, conflictingOutcome) {
					t.Fatal("conflicting outcome was overwritten")
				}
				root, err := os.OpenRoot(dir)
				if err != nil {
					t.Fatal(err)
				}
				defer root.Close()
				saved, err := readWholeAttempt(root, filepath.Base(savedPath), original)
				if err != nil || saved.Status != "unknown" || saved.RecordBinding != "unverified" ||
					saved.AttemptID != "" || saved.CheckTxCode != nil {
					t.Fatalf("unbound outcome replaced original UNKNOWN: %+v %v", saved, err)
				}
				return
			}
			var saved pqWholeAttempt
			if err := json.Unmarshal(output.Bytes(), &saved); err != nil || saved.Status != tc.status ||
				saved.ABCITransactionHash != original.ABCITransactionHash || saved.BatchHash != original.BatchHash {
				t.Fatalf("unexpected saved CheckTx outcome: %+v %v", saved, err)
			}
			if tc.status == "unknown" && (saved.CheckTxCode != nil || saved.CheckTxLog != "" || saved.Error == "") {
				t.Fatalf("UNKNOWN contains CheckTx outcome or lacks its cause: %+v", saved)
			}
			if (tc.name == "missing-code" || tc.name == "null-code") && saved.Error != "CheckTx response did not include a code" {
				t.Fatalf("UNKNOWN lost the missing CheckTx status cause: %+v", saved)
			}
			if tc.name == "broadcast-http-unavailable" && !strings.Contains(saved.Error, "503 Service Unavailable") {
				t.Fatalf("UNKNOWN lost the failed HTTP response cause: %+v", saved)
			}
			if tc.name == "lost-response" &&
				(!strings.Contains(saved.Error, "502 Bad Gateway") || !strings.Contains(saved.Error, "fixture upstream CheckTx failed")) {
				t.Fatalf("UNKNOWN lost the HTTP status or RPC error: %+v", saved)
			}
			var recovered, repeated bytes.Buffer
			if err := runReadPQWholeAttempt([]string{"-wire", wirePath, "-attempt-dir", dir}, &recovered, io.Discard); err != nil {
				t.Fatal(err)
			}
			err = runSubmitPQWhole(args, &repeated, io.Discard)
			if !bytes.Equal(output.Bytes(), recovered.Bytes()) || !bytes.Equal(output.Bytes(), repeated.Bytes()) ||
				(err == nil) != (tc.status == "checktx_accepted") || broadcasts.Load() != 1 || queries.Load() != 1 {
				t.Fatal("recovery or repeated command changed the original result or contacted the node")
			}
		})
	}
}
