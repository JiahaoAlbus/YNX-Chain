package chain

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"reflect"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
)

// This fixture uses the original resource authorization and a synthetic local
// ledger. It does not exercise a payment provider or an external account.
func resourceResultFixture(t *testing.T, kind string) (*Devnet, func(*Devnet) (ResourcePool, Transaction, error)) {
	t.Helper()
	d, err := NewPersistentDevnet(DefaultNetworkConfig("testnet"), t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	ownerKey, userKey := resourceTestKey(91), resourceTestKey(92)
	owner, user := resourceTestAddress(t, ownerKey), resourceTestAddress(t, userKey)
	if _, err := d.Faucet(owner, 100); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Faucet(user, 100); err != nil {
		t.Fatal(err)
	}
	create := ResourcePoolCreateInput{PoolType: "dapp", Name: "source fixture", AllowedBeneficiaries: []string{user}, AllowedScopes: []string{"dapp_action"}, AllowedResourceTypes: []string{"bandwidth", "compute"}, PerActionLimit: ResourceUnits{Bandwidth: 8, Compute: 2}, CumulativeAllowance: ResourceUnits{Bandwidth: 30, Compute: 6}, ExpiresAt: time.Now().UTC().Add(time.Hour), IdempotencyKey: "source-pool"}
	create.Authorization = mustResourceAuthorization(t, ownerKey, d.cfg.ChainID, ResourcePoolCreateAction, create, 1)
	if kind == ResourcePoolCreateAction {
		return d, func(d *Devnet) (ResourcePool, Transaction, error) { return d.CreateResourcePool(create) }
	}
	pool, _, err := d.CreateResourcePool(create)
	if err != nil {
		t.Fatal(err)
	}
	switch kind {
	case ResourcePoolFundAction:
		in := ResourcePoolFundInput{PoolID: pool.ID, Additional: ResourceUnits{Bandwidth: 3}, ExpectedPolicyHash: pool.PolicyHash, IdempotencyKey: "source-fund"}
		in.Authorization = mustResourceAuthorization(t, ownerKey, d.cfg.ChainID, kind, in, 2)
		return d, func(d *Devnet) (ResourcePool, Transaction, error) { return d.FundResourcePool(in) }
	case ResourcePoolPolicyAction:
		in := ResourcePoolPolicyInput{PoolID: pool.ID, AllowedBeneficiaries: []string{user}, AllowedScopes: []string{"dapp_action", "wallet_action"}, AllowedResourceTypes: []string{"bandwidth", "compute"}, PerActionLimit: ResourceUnits{Bandwidth: 8, Compute: 2}, ExpiresAt: time.Now().UTC().Add(2 * time.Hour), ExpectedPolicyHash: pool.PolicyHash, IdempotencyKey: "source-policy"}
		in.Authorization = mustResourceAuthorization(t, ownerKey, d.cfg.ChainID, kind, in, 2)
		return d, func(d *Devnet) (ResourcePool, Transaction, error) { return d.UpdateResourcePoolPolicy(in) }
	case ResourcePoolStatusAction:
		in := ResourcePoolStatusInput{PoolID: pool.ID, Status: "paused", ExpectedPolicyHash: pool.PolicyHash, IdempotencyKey: "source-status"}
		in.Authorization = mustResourceAuthorization(t, ownerKey, d.cfg.ChainID, kind, in, 2)
		return d, func(d *Devnet) (ResourcePool, Transaction, error) { return d.UpdateResourcePoolStatus(in) }
	case ResourceSponsorAction:
		in := ResourceSponsorshipInput{PoolID: pool.ID, Beneficiary: user, Scope: "dapp_action", ResourceType: "bandwidth", Amount: 2, ActionReference: "resource:source", IdempotencyKey: "source-sponsor"}
		in.Authorization = mustResourceAuthorization(t, userKey, d.cfg.ChainID, kind, in, 1)
		return d, func(d *Devnet) (ResourcePool, Transaction, error) {
			_, tx, err := d.SponsorResource(in)
			return ResourcePool{}, tx, err
		}
	default:
		t.Fatal("unknown resource action")
		return nil, nil
	}
}

func TestResourceOriginalResultsDoNotAliasLedger(t *testing.T) {
	for _, kind := range []string{ResourcePoolCreateAction, ResourcePoolFundAction, ResourcePoolPolicyAction, ResourcePoolStatusAction, ResourceSponsorAction} {
		t.Run(kind, func(t *testing.T) {
			d, submit := resourceResultFixture(t, kind)
			for stage := 0; stage < 3; stage++ {
				if stage == 1 {
					d.ProduceBlock()
				}
				if stage == 2 {
					cold, err := NewPersistentDevnet(d.cfg, d.dataDir)
					if err != nil {
						t.Fatal(err)
					}
					d = cold
				}
				pool, tx, err := submit(d)
				if err != nil || tx.Hash == "" {
					t.Fatalf("stage %d: %v", stage, err)
				}
				original, status, found := d.TransactionWithDurability(tx.Hash)
				if !found || (stage == 0 && status.Status != "pending_durable") || (stage > 0 && status.Status != "durable") {
					t.Fatalf("stage %d: %+v", stage, status)
				}
				before, err := json.Marshal(original)
				if err != nil {
					t.Fatal(err)
				}
				onDisk, err := os.ReadFile(d.snapshotPath())
				if err != nil {
					t.Fatal(err)
				}
				var expectedPool []byte
				if kind != ResourceSponsorAction {
					expectedPool, err = json.Marshal(pool)
					if err != nil {
						t.Fatal(err)
					}
					actual, ok := d.ResourcePool(pool.ID)
					if !ok {
						t.Fatal("pool missing")
					}
					want, err := json.Marshal(actual)
					if err != nil {
						t.Fatal(err)
					}
					if len(pool.AllowedBeneficiaries) == 0 || len(pool.AllowedScopes) == 0 || len(pool.AllowedResourceTypes) == 0 {
						t.Fatal("fixture lacks pool arrays")
					}
					pool.AllowedBeneficiaries[0] = "changed"
					pool.AllowedScopes[0] = "changed"
					pool.AllowedResourceTypes[0] = "changed"
					after, ok := d.ResourcePool(actual.ID)
					got, err := json.Marshal(after)
					if err != nil || !ok || !bytes.Equal(want, got) {
						t.Fatalf("stage %d returned pool aliases ledger", stage)
					}
				}
				if stage > 0 {
					if len(tx.Logs) == 0 || len(tx.Logs[0].Topics) == 0 {
						t.Fatal("missing original mined log")
					}
					tx.Logs[0].Data = "changed"
					tx.Logs[0].Topics[0] = "changed"
				}
				after, afterStatus, found := d.TransactionWithDurability(original.Hash)
				got, err := json.Marshal(after)
				if err != nil || !found || afterStatus.Status != status.Status || !bytes.Equal(before, got) {
					t.Fatalf("stage %d original transaction changed", stage)
				}
				againPool, againTx, err := submit(d)
				if err != nil {
					t.Fatalf("stage %d original replay: %v", stage, err)
				}
				againWire, err := json.Marshal(againTx)
				if err != nil || !bytes.Equal(before, againWire) {
					t.Fatalf("stage %d returned transaction changed original replay", stage)
				}
				if kind != ResourceSponsorAction {
					againWire, err = json.Marshal(againPool)
					if err != nil || !bytes.Equal(expectedPool, againWire) {
						t.Fatalf("stage %d returned pool changed original replay snapshot", stage)
					}
				}
				afterDisk, err := os.ReadFile(d.snapshotPath())
				if err != nil || !bytes.Equal(onDisk, afterDisk) {
					t.Fatal("readback changed durable bytes", err)
				}
			}
		})
	}
}

func TestResourceUnknownResultAndSliceShape(t *testing.T) {
	d, submit := resourceResultFixture(t, ResourcePoolCreateAction)
	unblock := blockSnapshotWrite(t, d.snapshotIntegrityMarkerPath()+".tmp")
	defer unblock()
	pool, tx, err := submit(d)
	if !errors.Is(err, ErrSnapshotDurabilityUncertain) || tx.Hash == "" {
		t.Fatalf("first UNKNOWN lost: %+v %v", tx, err)
	}
	before, ok := d.ResourcePool(pool.ID)
	if !ok {
		t.Fatal("UNKNOWN pool missing")
	}
	pool.AllowedScopes[0] = "changed"
	after, ok := d.ResourcePool(before.ID)
	if !ok || !reflect.DeepEqual(before, after) {
		t.Fatal("UNKNOWN returned pool aliases ledger")
	}
	_, state, found := d.TransactionWithDurability(tx.Hash)
	if !found || state.Status != "uncertain" {
		t.Fatal("UNKNOWN changed")
	}
	for _, p := range []ResourcePool{{}, {AllowedBeneficiaries: []string{}, AllowedScopes: []string{}, AllowedResourceTypes: []string{}}} {
		if got := cloneResourcePoolResult(p); !reflect.DeepEqual(p, got) {
			t.Fatal("nil/empty pool output shape changed")
		}
	}
}

func TestPQResourceOriginalReplayDoesNotAliasLedger(t *testing.T) {
	for _, kind := range []string{ynxauth.ActionResourceDelegate, ynxauth.ActionResourceRent} {
		t.Run(kind, func(t *testing.T) {
			f := newPQLedger(t)
			f.activate(t)
			var payload any
			if kind == ynxauth.ActionResourceDelegate {
				payload = f.actionDelegation("resource-detach", 5)
			} else {
				payload = f.actionRental(t, "resource-detach", ProtocolResourceProvider)
			}
			wire := f.actionMember(t, kind, payload, 2, 0, 1)
			tx, replay, err := f.d.SubmitPQAction(wire)
			if err != nil || replay {
				t.Fatalf("initial action: %v replay=%t", err, replay)
			}
			f.d.ProduceBlock()
			for stage := 0; stage < 2; stage++ {
				if stage == 1 {
					cold, err := NewPersistentDevnet(f.d.cfg, f.d.dataDir)
					if err != nil {
						t.Fatal(err)
					}
					f.d = cold
				}
				result, replay, err := f.d.SubmitPQAction(wire)
				if err != nil || !replay || result.Hash != tx.Hash || len(result.Logs) == 0 || len(result.Logs[0].Topics) == 0 {
					t.Fatalf("original replay: %+v %t %v", result, replay, err)
				}
				original, status, found := f.d.TransactionWithDurability(tx.Hash)
				if !found || status.Status != "durable" {
					t.Fatal("missing durable original")
				}
				before, err := json.Marshal(original)
				if err != nil {
					t.Fatal(err)
				}
				result.Logs[0].Data = "changed"
				result.Logs[0].Topics[0] = "changed"
				after, state, found := f.d.TransactionWithDurability(tx.Hash)
				got, err := json.Marshal(after)
				if err != nil || !found || state.Status != "durable" || !bytes.Equal(before, got) {
					t.Fatal("PQ resource replay aliases original")
				}
			}
		})
	}
}
