package bftgateway

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
)

// These controls exercise the real handlers using ephemeral test keys and
// fixed synthetic Comet observations. No verifier callback is altered.
func checkRejectedCodeBinding(t *testing.T, f *pqGatewayFixture, route string, wire, payload []byte, mismatch, indexedData, checkTxData string) {
	t.Helper()
	nativeHash := consensus.SignedTransactionHash(wire)
	abciHash := consensus.SignedTransactionHash(payload)
	type testCase struct {
		name       string
		broadcast  cometTxResult
		indexed    cometTxResult
		check      cometTxResult
		wantStatus int
		wantError  string
		wantReads  int32
	}
	base := cometTxResult{Code: 7, Log: "original rejection"}
	cases := []testCase{
		{name: "matching", broadcast: base, indexed: base, wantStatus: 422, wantError: base.Log, wantReads: 1},
		{name: "matching-nil-empty", broadcast: cometTxResult{Code: 7, Log: base.Log, Data: []byte{}}, indexed: base, wantStatus: 422, wantError: base.Log, wantReads: 1},
		{name: "different-code", broadcast: base, indexed: cometTxResult{Code: 8, Log: base.Log}, wantStatus: 202, wantError: mismatch, wantReads: 1},
		{name: "different-log", broadcast: base, indexed: cometTxResult{Code: 7, Log: "other rejection"}, wantStatus: 202, wantError: mismatch, wantReads: 1},
		{name: "broadcast-data", broadcast: cometTxResult{Code: 7, Log: base.Log, Data: []byte("unexpected")}, indexed: base, wantStatus: 202, wantError: mismatch, wantReads: 1},
		{name: "indexed-data", broadcast: base, indexed: cometTxResult{Code: 7, Log: base.Log, Data: []byte("unexpected")}, wantStatus: 202, wantError: indexedData, wantReads: 1},
		{name: "checktx-data", check: cometTxResult{Code: 2, Log: "check rejected", Data: []byte("unexpected")}, wantStatus: 202, wantError: checkTxData},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var posts, reads atomic.Int32
			authSource := newPQMock(t, f)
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
						t.Error("original outbound request changed")
						http.Error(w, "unexpected request", http.StatusBadRequest)
						return
					}
					var result cometBroadcast
					result.Result.Hash = strings.ToUpper(strings.TrimPrefix(abciHash, "0x"))
					result.Result.Height = "3"
					result.Result.CheckTx, result.Result.TxResult = tc.check, tc.broadcast
					_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": 1, "result": result.Result})
				case r.Method == http.MethodGet && r.URL.Path == "/tx":
					reads.Add(1)
					if r.URL.Query().Get("hash") != abciHash || r.URL.Query().Get("prove") != "true" {
						t.Error("original indexed read changed")
					}
					_ = json.NewEncoder(w).Encode(cometTxLookup{Result: cometTx{Hash: strings.ToUpper(strings.TrimPrefix(abciHash, "0x")), Height: "3", Tx: payload, TxResult: tc.indexed}})
				case r.Method == http.MethodGet && r.URL.Path == "/abci_query":
					// Delegate the actual unmodified authorization/history query.
					authSource.serve(w, r)
				default:
					t.Errorf("unexpected synthetic RPC %s %s", r.Method, r.URL.Path)
					http.Error(w, "unexpected", http.StatusNotFound)
				}
			}))
			defer rpc.Close()
			g, err := New(Config{CometRPCURL: rpc.URL})
			if err != nil {
				t.Fatal(err)
			}
			req := httptest.NewRequest(http.MethodPost, route, bytes.NewReader(wire))
			req.Header.Set("Content-Type", "application/octet-stream")
			recorder := httptest.NewRecorder()
			g.Handler().ServeHTTP(recorder, req)
			var view struct {
				Status                string `json:"status"`
				Committed             bool   `json:"committed"`
				NativeTransactionHash string `json:"nativeTransactionHash"`
				ABCITransactionHash   string `json:"abciTransactionHash"`
				ReadbackURL           string `json:"readbackUrl"`
				Error                 string `json:"error"`
			}
			if err = json.Unmarshal(recorder.Body.Bytes(), &view); err != nil {
				t.Fatal(err)
			}
			wantState := "unknown"
			if tc.wantStatus == 422 {
				wantState = "rejected"
			}
			if recorder.Code != tc.wantStatus || view.Status != wantState || view.Committed || view.Error != tc.wantError || view.NativeTransactionHash != nativeHash || view.ABCITransactionHash != abciHash || !strings.HasSuffix(view.ReadbackURL, nativeHash) {
				t.Fatalf("got %d %+v; want %d %s %q with original hashes", recorder.Code, view, tc.wantStatus, wantState, tc.wantError)
			}
			read := httptest.NewRecorder()
			g.Handler().ServeHTTP(read, httptest.NewRequest(http.MethodGet, view.ReadbackURL, nil))
			var observed struct {
				Status string `json:"status"`
				Native string `json:"nativeTransactionHash"`
			}
			if err := json.Unmarshal(read.Body.Bytes(), &observed); err != nil || read.Code != http.StatusAccepted || observed.Status != "unknown" || observed.Native != nativeHash {
				t.Fatalf("original readback was not independent UNKNOWN: %d %+v %v", read.Code, observed, err)
			}
			if posts.Load() != 1 || reads.Load() != tc.wantReads {
				t.Fatalf("POST/index count changed: %d/%d", posts.Load(), reads.Load())
			}
		})
	}
}

func TestPQSingleRejectedBroadcastCodeAgreement(t *testing.T) {
	f := newGatewayMemberFixture(t)
	checkRejectedCodeBinding(t, f, "/transactions/pq/broadcast", f.wire, f.payload, "broadcast and indexed rejection disagree", "failed single PQ transaction has unexpected execution data", "single PQ CheckTx rejection has unexpected execution data")
}

func TestPQActionRejectedBroadcastCodeAgreement(t *testing.T) {
	f := newPQGatewayFixture(t)
	wire := gatewayActionWire(t, f, ynxauth.ActionStake, ynxauth.StakePayload{Amount: 2}, 2, 0, 1)
	_, payload, _, err := decodeIngressPQAction(wire, "application/octet-stream")
	if err != nil {
		t.Fatal(err)
	}
	checkRejectedCodeBinding(t, f, "/transactions/pq/actions/broadcast", wire, payload, "broadcast and indexed action rejection disagree", "rejected action acquired execution identity data", "action CheckTx rejection has unexpected data")
}

func TestPQEthereumRejectedBroadcastCodeAgreement(t *testing.T) {
	f := newPQGatewayFixture(t)
	wire := gatewayEthereumWire(t, f, gatewayEthereumIntent(f, 0, 1), 1)
	payload, err := consensus.EncodePQTransaction(consensus.PQEthereumValueType, wire)
	if err != nil {
		t.Fatal(err)
	}
	checkRejectedCodeBinding(t, f, "/transactions/pq/ethereum/broadcast", wire, payload, "PQ Ethereum rejection evidence disagrees", "rejected PQ Ethereum acquired execution identity", "PQ Ethereum rejected CheckTx has identity data")
}

func TestPQActionStakeBroadcastOriginalSuccess(t *testing.T) {
	f := newPQGatewayFixture(t)
	m := newPQMock(t, f)
	server := gatewayPQServer(t, m)
	wire := gatewayActionWire(t, f, ynxauth.ActionStake, ynxauth.StakePayload{Amount: 2}, 2, 0, 1)
	setGatewayAction(t, m, wire, nil, 3)
	code, view := actionHTTP(t, server.URL+"/transactions/pq/actions/broadcast", "application/octet-stream", wire)
	if code != http.StatusOK || view.Status != "committed" || !view.Committed || view.ExecutionHeight != 3 || view.NativeTransactionHash != consensus.SignedTransactionHash(wire) || view.ABCITransactionHash != consensus.SignedTransactionHash(f.payload) {
		t.Fatalf("original successful action changed: %d %+v", code, view)
	}
	code, read := actionHTTP(t, server.URL+view.ABCIReadbackURL, "", nil)
	if code != http.StatusOK || !read.Committed || read.NativeTransactionHash != view.NativeTransactionHash || read.ABCITransactionHash != view.ABCITransactionHash || m.posts != 1 {
		t.Fatalf("original successful action readback changed: %d %+v", code, read)
	}
}
