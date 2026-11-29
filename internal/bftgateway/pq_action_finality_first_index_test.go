package bftgateway

import (
	"bytes"
	"crypto/sha256"
	"net/http"
	"sync/atomic"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	cmtjson "github.com/cometbft/cometbft/libs/json"
	coretypes "github.com/cometbft/cometbft/rpc/core/types"
	"github.com/decred/dcrd/dcrec/secp256k1/v4/ecdsa"
)

// This uses only the existing synthetic stake fixture and local read-only RPC.
// The first returned transaction's result code/log can differ; the original
// transaction, block results and signature-verification input remain unchanged.
func TestPQActionRejectedFinalityFirstIndexBinding(t *testing.T) {
	f, _, classic := newGatewayMigrationFixture(t)
	engine := newPQActionFinalityEngine(t, f)
	validator := f.migration.Validators[0].Address
	legacy, err := consensus.NewSignedApplicationAction(classic, f.migration.Network.ChainID, consensus.ActionStakeDelegate, consensus.StakeDelegatePayload{Validator: validator, AmountYNXT: 20}, 1)
	if err != nil {
		t.Fatal(err)
	}
	original, err := consensus.EncodeSignedApplicationAction(legacy)
	if err != nil {
		t.Fatal(err)
	}
	_, first := engine.apply(t, original)
	if len(first.TxResults) != 1 || first.TxResults[0].Code != 0 {
		t.Fatal("synthetic delegation failed")
	}
	migration, err := ynxauth.DecodeMigration(f.wire)
	if err != nil {
		t.Fatal(err)
	}
	migration.Intent.LedgerNonce, migration.Intent.ActivateAt = 2, 4
	message, err := migration.Intent.SigningBytes()
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256(message)
	migration.ClassicSignature = ecdsa.Sign(classic, digest[:]).Serialize()
	migration.NewKeyProof = signGatewayWhole(t, f.key, f.network, f.owner, ynxauth.MigrationPurpose, [][]byte{message})
	migrationWire, err := migration.Encode()
	if err != nil {
		t.Fatal(err)
	}
	migrationRaw, err := consensus.EncodePQTransaction(consensus.PQMigrationType, migrationWire)
	if err != nil {
		t.Fatal(err)
	}
	_, registered := engine.apply(t, migrationRaw)
	if len(registered.TxResults) != 1 || registered.TxResults[0].Code != 0 {
		t.Fatal("synthetic migration failed")
	}
	var txs [][]byte
	for _, amount := range []uint64{7, 8} {
		wire := gatewayActionWire(t, f, ynxauth.ActionStakeUnbond, ynxauth.StakeUnbondPayload{DelegationID: consensus.StakingDelegationID(f.owner, validator), AmountYNXT: amount}, 3, 1, 2)
		raw, err := consensus.EncodePQStakingActionTransaction(wire, [][]byte{original})
		if err != nil {
			t.Fatal(err)
		}
		txs = append(txs, raw)
	}
	height, results := engine.apply(t, txs...)
	if len(results.TxResults) != 2 || results.TxResults[0].Code != 0 || results.TxResults[1].Code == 0 || len(results.TxResults[1].Data) != 0 {
		t.Fatal("synthetic rejection missing")
	}
	engine.apply(t)
	observed := engine.observation(t, height, 1)
	if observed.tx.TxResult.Code == ^uint32(0) {
		t.Fatal("fixture code cannot increment")
	}
	g := actionFinalityGateway(t, observed)
	nativeRoute, outerRoute := actionFinalityRoutes(observed)
	initial := observed.status.SyncInfo
	for _, tc := range []struct {
		name            string
		first           int
		pending         bool
		status          int
		result, errText string
		reads           int
	}{
		{"same-code", 0, false, http.StatusOK, "collected", "", 2},
		{"different-first-log", 2, false, http.StatusOK, "collected", "", 2},
		{"different-first-code", 1, false, http.StatusBadGateway, "unavailable", "finality action execution result differs from first indexed original", 2},
		{"different-first-code-pending", 1, true, http.StatusBadGateway, "unavailable", "finality action execution result differs from first indexed original", 2},
		{"same-code-pending", 0, true, http.StatusAccepted, "pending", "", 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			observed.status.SyncInfo = initial
			if tc.pending {
				observed.status.SyncInfo.LatestBlockHeight = height
				observed.status.SyncInfo.LatestBlockHash = bytes.Clone(observed.blocks[0].Header.Hash())
			}
			var reads atomic.Int32
			observed.mutate = func(path string, raw []byte) []byte {
				if path != "/tx" {
					return raw
				}
				if reads.Add(1) != 1 || tc.first == 0 {
					return raw
				}
				var v coretypes.ResultTx
				if err := cmtjson.Unmarshal(raw, &v); err != nil {
					t.Errorf("decode synthetic RPC: %v", err)
					return raw
				}
				if tc.first == 1 {
					v.TxResult.Code++
				} else {
					v.TxResult.Log = "different synthetic log"
				}
				out, err := cmtjson.Marshal(&v)
				if err != nil {
					t.Errorf("encode synthetic RPC: %v", err)
					return raw
				}
				return out
			}
			defer func() { observed.mutate = nil }()
			code, view := finalityRouteGET(t, g, outerRoute)
			if code != tc.status || view.Status != tc.result || view.IndependentFinality || view.ProofVerification != "not-performed" {
				t.Fatalf("code=%d status=%s error=%q", code, view.Status, view.Error)
			}
			if tc.errText != "" && view.Error != tc.errText {
				t.Fatalf("error=%q", view.Error)
			}
			if tc.errText != "" && view.Proof != nil {
				t.Fatal("conflict acquired proof")
			}
			if tc.status == http.StatusOK && (view.Proof == nil || view.ObservedExecutionStatus != "rejected") {
				t.Fatal("original proof missing")
			}
			if tc.status == http.StatusAccepted && (view.Proof != nil || view.ObservedExecutionStatus != "rejected") {
				t.Fatal("pending result changed")
			}
			if int(reads.Load()) != tc.reads {
				t.Fatalf("reads=%d want=%d", reads.Load(), tc.reads)
			}
		})
	}
	observed.status.SyncInfo = initial
	code, view := finalityRouteGET(t, g, nativeRoute)
	if code != http.StatusBadGateway || view.Proof != nil {
		t.Fatal("rejected action falsely has native success history")
	}
}
