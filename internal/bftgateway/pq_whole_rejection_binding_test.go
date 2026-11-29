package bftgateway

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
)

// Only publicly recorded Whole bytes and fixed synthetic Comet responses are
// used; no signing, verification callback, node, or real account is invoked.
func TestWholeRejectedBroadcastRequiresIndexedResultAgreement(t *testing.T) {
	fixture, err := os.ReadFile("../ynxbatch/testdata/js-interop.json")
	if err != nil {
		t.Fatal(err)
	}
	var public struct {
		Whole string `json:"whole"`
	}
	if err = json.Unmarshal(fixture, &public); err != nil {
		t.Fatal(err)
	}
	wire, err := base64.StdEncoding.DecodeString(public.Whole)
	if err != nil {
		t.Fatal(err)
	}
	whole, payload, err := decodeIngressWhole(wire)
	if err != nil {
		t.Fatal(err)
	}
	abciHash, batchHash := consensus.SignedTransactionHash(payload), consensus.SignedTransactionHash(wire)
	dataFor := func(message string) []byte {
		t.Helper()
		members := make([]chain.PQBatchMemberResult, len(whole.Messages))
		for i := range members {
			members[i] = chain.PQBatchMemberResult{Index: uint32(i), Outcome: "rejected", Error: message}
		}
		data, err := json.Marshal(consensus.PQBatchExecutionResult{ABCITransactionHash: abciHash, BatchHash: batchHash, ExecutionHeight: 3, Results: members})
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	rejectedData := dataFor("original rejected")
	otherData := dataFor("other rejected")
	base := cometTxResult{Code: 7, Log: "indexed rejected"}
	withData := base
	withData.Data = rejectedData
	cases := []struct {
		name      string
		broadcast cometTxResult
		indexed   cometTxResult
		unknown   bool
	}{
		{"matching-empty", base, base, false},
		{"matching-data", withData, withData, false},
		{"matching-nil-empty", cometTxResult{Code: 7, Log: base.Log, Data: []byte{}}, base, false},
		{"different-code", cometTxResult{Code: 8, Log: base.Log, Data: rejectedData}, withData, true},
		{"different-log", cometTxResult{Code: 7, Log: "other log", Data: rejectedData}, withData, true},
		{"different-data", cometTxResult{Code: 7, Log: base.Log, Data: otherData}, withData, true},
		{"missing-broadcast-data", base, withData, true},
		{"missing-indexed-data", withData, base, true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var posts, reads atomic.Int32
			rpc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.Method == http.MethodPost && r.URL.Path == "/":
					posts.Add(1)
					body, err := io.ReadAll(r.Body)
					var request struct {
						JSONRPC string `json:"jsonrpc"`
						ID      int    `json:"id"`
						Method  string `json:"method"`
						Params  struct {
							Tx []byte `json:"tx"`
						} `json:"params"`
					}
					if err != nil || json.Unmarshal(body, &request) != nil || request.JSONRPC != "2.0" || request.ID != 1 || request.Method != "broadcast_tx_commit" || !bytes.Equal(request.Params.Tx, payload) {
						t.Error("original POST changed")
						http.Error(w, "bad request", http.StatusBadRequest)
						return
					}
					var result cometBroadcast
					result.Result.Hash = strings.ToUpper(strings.TrimPrefix(abciHash, "0x"))
					result.Result.Height = "3"
					result.Result.TxResult = tc.broadcast
					_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": 1, "result": result.Result})
				case r.Method == http.MethodGet && r.URL.Path == "/tx":
					reads.Add(1)
					if r.URL.Query().Get("hash") != abciHash || r.URL.Query().Get("prove") != "true" {
						t.Error("original indexed lookup changed")
					}
					_ = json.NewEncoder(w).Encode(cometTxLookup{Result: cometTx{Hash: strings.ToUpper(strings.TrimPrefix(abciHash, "0x")), Height: "3", Tx: payload, TxResult: tc.indexed}})
				default:
					t.Errorf("unexpected synthetic RPC route %s %s", r.Method, r.URL.Path)
					http.Error(w, "unexpected", http.StatusNotFound)
				}
			}))
			defer rpc.Close()
			g, err := New(Config{CometRPCURL: rpc.URL})
			if err != nil {
				t.Fatal(err)
			}
			req := httptest.NewRequest(http.MethodPost, "/transactions/pq/batches/broadcast", bytes.NewReader(wire))
			req.Header.Set("Content-Type", "application/octet-stream")
			recorder := httptest.NewRecorder()
			g.Handler().ServeHTTP(recorder, req)
			var view PQWholeView
			if err = json.Unmarshal(recorder.Body.Bytes(), &view); err != nil {
				t.Fatal(err)
			}
			wantCode, wantStatus := http.StatusUnprocessableEntity, "rejected"
			if tc.unknown {
				wantCode, wantStatus = http.StatusAccepted, "unknown"
			}
			if recorder.Code != wantCode || view.Status != wantStatus || view.Committed || view.ABCITransactionHash != abciHash || view.BatchHash != batchHash || view.ReadbackURL != "/transactions/pq/wholes/"+abciHash {
				t.Fatalf("broadcast/index outcome = %d %+v, want %d %s with original identities", recorder.Code, view, wantCode, wantStatus)
			}
			if !tc.unknown && view.Error != tc.indexed.Log {
				t.Fatal("original rejection reason changed")
			}
			if !tc.unknown && len(tc.indexed.Data) != 0 && len(view.Results) != len(whole.Messages) {
				t.Fatal("original rejected members lost")
			}
			if tc.unknown {
				if view.Error != "broadcast/readback rejection evidence mismatch" {
					t.Fatalf("mismatch first cause changed: %q", view.Error)
				}
				read := httptest.NewRecorder()
				g.Handler().ServeHTTP(read, httptest.NewRequest(http.MethodGet, view.ReadbackURL, nil))
				var readback PQWholeView
				if err = json.Unmarshal(read.Body.Bytes(), &readback); err != nil || read.Code != http.StatusOK || readback.Status != "rejected" || readback.Error != tc.indexed.Log || readback.ABCITransactionHash != abciHash {
					t.Fatalf("original readback unavailable: %d %+v %v", read.Code, readback, err)
				}
			}
			if posts.Load() != 1 || reads.Load() != 1+boolInt32(tc.unknown) {
				t.Fatalf("unexpected POST/read count %d/%d", posts.Load(), reads.Load())
			}
		})
	}
}

func boolInt32(value bool) int32 {
	if value {
		return 1
	}
	return 0
}
