package consensus

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
	abci "github.com/cometbft/cometbft/abci/types"
	secpECDSA "github.com/decred/dcrd/dcrec/secp256k1/v4/ecdsa"
)

func TestResourceSponsorRejectsActivatedPoolOwnerAfterRestart(t *testing.T) {
	ctx := context.Background()
	ownerKey, userKey := deterministicPrivateKey(121), deterministicPrivateKey(122)
	owner, user := mustNativeAddress(t, ownerKey), mustNativeAddress(t, userKey)
	devnet := chain.NewDevnet(chain.DefaultNetworkConfig("testnet"))
	for _, addr := range []string{owner, user} {
		if _, err := devnet.Faucet(addr, 100); err != nil {
			t.Fatal(err)
		}
	}
	devnet.ProduceBlock()
	if err := devnet.EnableAccountPQ(2); err != nil {
		t.Fatal(err)
	}
	migration, err := devnet.ExportConsensusMigrationState()
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "state.json")
	app, err := NewPersistentApplication(migration, path)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Unix(1802736000, 0).UTC()
	blockTime := func(h int64) time.Time { return start.Add(time.Duration(h-int64(migration.Height)) * time.Minute) }
	commit := func(a *Application, txs ...[]byte) {
		t.Helper()
		h := a.committed.Height + 1
		r, err := a.FinalizeBlock(ctx, &abci.RequestFinalizeBlock{Height: h, Time: blockTime(h), Txs: txs})
		if err != nil || len(r.TxResults) != len(txs) {
			t.Fatalf("finalize: %+v %v", r, err)
		}
		for _, tx := range r.TxResults {
			if tx.Code != 0 {
				t.Fatalf("fixture rejected: %s", tx.Log)
			}
		}
		if _, err := a.Commit(ctx, &abci.RequestCommit{}); err != nil {
			t.Fatal(err)
		}
	}
	create := ResourcePoolCreatePayload{PoolType: "merchant", Name: "Policy control", Public: false, AllowedBeneficiaries: []string{user}, AllowedScopes: []string{"pay_api"}, AllowedResourceTypes: []string{"bandwidth"}, PerActionLimit: chain.ResourceUnits{Bandwidth: 3}, CumulativeAllowance: chain.ResourceUnits{Bandwidth: 12}, ExpiresAt: start.Add(time.Hour), IdempotencyKey: "pq-pool"}
	createRaw := mustResourceAction(t, ownerKey, ActionResourcePoolCreate, create, 1)
	poolID := "rsp_" + ApplicationActionRecordID("resource-pool", ApplicationActionHash(createRaw))
	commit(app, createRaw)
	sponsor := ResourceSponsorshipPayload{PoolID: poolID, Beneficiary: user, Scope: "pay_api", ResourceType: "bandwidth", Amount: 2, ActionReference: "pay:policy-control", IdempotencyKey: "pq-sponsor"}
	sponsorRaw := mustResourceAction(t, userKey, ActionResourceSponsor, sponsor, 1)
	key, pair, err := ynxbatch.KeyGen()
	if err != nil {
		t.Fatal(err)
	}
	defer key.Destroy()
	network, err := hex.DecodeString(migration.OriginalGenesisHash)
	if err != nil {
		t.Fatal(err)
	}
	activation := uint64(app.committed.Height + 3)
	intent := ynxauth.RegistrationIntent{ChainID: network, Owner: owner, PKA: pair.PKA, PKB: pair.PKB, PriorRevision: 0, NewRevision: 1, LedgerNonce: 2, ActivateAt: activation}
	message, err := intent.SigningBytes()
	if err != nil {
		t.Fatal(err)
	}
	whole, _ := consensusPQProof(t, key, network, owner, ynxauth.MigrationPurpose, message)
	digest := sha256.Sum256(message)
	registration := ynxauth.Migration{Intent: intent, ClassicPublicKey: ownerKey.PubKey().SerializeCompressed(), ClassicSignature: secpECDSA.Sign(ownerKey, digest[:]).Serialize(), NewKeyProof: whole}
	wire, err := registration.Encode()
	if err != nil {
		t.Fatal(err)
	}
	migrationTx, err := EncodePQTransaction(PQMigrationType, wire)
	if err != nil {
		t.Fatal(err)
	}
	commit(app, migrationTx)
	if check, err := app.CheckTx(ctx, &abci.RequestCheckTx{Tx: sponsorRaw}); err != nil || check.Code != 0 {
		t.Fatalf("preactivation request rejected: %+v %v", check, err)
	}
	checkpoint, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	controlPath := filepath.Join(t.TempDir(), "control.json")
	if err := os.WriteFile(controlPath, checkpoint, 0600); err != nil {
		t.Fatal(err)
	}
	control, err := NewPersistentApplication(migration, controlPath)
	if err != nil {
		t.Fatal(err)
	}
	commit(control, sponsorRaw)
	if len(control.committed.ResourceSponsorships) != 1 || control.committed.ResourcePools[0].Consumed.Bandwidth != 2 {
		t.Fatal("preactivation request did not consume original pool")
	}
	commit(app)
	if uint64(app.committed.Height+1) != activation {
		t.Fatal("unexpected activation boundary")
	}
	before := aaPolicyStateBytes(t, app.committed)
	beforeFile, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	check := func(a *Application) {
		t.Helper()
		r, err := a.CheckTx(ctx, &abci.RequestCheckTx{Tx: sponsorRaw})
		if err != nil || r.Code != CodeInvalidTx || !strings.Contains(r.Log, "post-quantum") {
			t.Fatalf("active pool owner was not rejected: %+v %v", r, err)
		}
	}
	check(app)
	if app.pending != nil || !bytes.Equal(before, aaPolicyStateBytes(t, app.committed)) {
		t.Fatal("CheckTx mutated state")
	}
	r, err := app.FinalizeBlock(ctx, &abci.RequestFinalizeBlock{Height: app.committed.Height + 1, Time: blockTime(app.committed.Height + 1), Txs: [][]byte{sponsorRaw}})
	if err != nil || len(r.TxResults) != 1 || r.TxResults[0].Code != CodeInvalidTx || !strings.Contains(r.TxResults[0].Log, "post-quantum") {
		t.Fatalf("finalize accepted active sponsor: %+v %v", r, err)
	}
	if app.pending == nil {
		t.Fatal("missing pending block")
	}
	pending := *app.pending
	pending.Height = app.committed.Height
	if !bytes.Equal(before, aaPolicyStateBytes(t, pending)) {
		t.Fatal("rejected sponsorship changed pending state")
	}
	afterFile, err := os.ReadFile(path)
	if err != nil || !bytes.Equal(beforeFile, afterFile) {
		t.Fatal("rejected sponsorship changed durable state", err)
	}
	if _, err := app.Commit(ctx, &abci.RequestCommit{}); err != nil {
		t.Fatal(err)
	}
	cold, err := NewPersistentApplication(migration, path)
	if err != nil {
		t.Fatal(err)
	}
	recovered := cold.committed
	recovered.Height = app.committed.Height - 1
	if !bytes.Equal(before, aaPolicyStateBytes(t, recovered)) {
		t.Fatal("restart changed pool, accounting, nonce, or policy")
	}
	check(cold)
}
