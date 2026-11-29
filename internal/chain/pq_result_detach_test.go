package chain

import (
	"bytes"
	"encoding/json"
	"errors"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
)

// Exercises only ordinary original-wire submission and reconciliation with
// generated local keys. No callback or verifier input is modified.
func TestPQOriginalResultsDoNotAliasLedger(t *testing.T) {
	for _, kind := range []string{"migration", "transfer", "action_stake", "revocation"} {
		t.Run(kind, func(t *testing.T) {
			f := newPQLedger(t)
			var wire []byte
			var submit func(*Devnet) (Transaction, bool, error)
			switch kind {
			case "migration":
				wire = f.migration(t, 2, 1)
				submit = func(d *Devnet) (Transaction, bool, error) { return d.SubmitAccountMigration(wire) }
			case "transfer":
				f.activate(t)
				wire = f.member(t, 2, 7)
				submit = func(d *Devnet) (Transaction, bool, error) { return d.SubmitPQTransfer(wire) }
			case "action_stake":
				f.activate(t)
				wire = f.actionMember(t, ynxauth.ActionStake, ynxauth.StakePayload{Amount: 5}, 2, 0, 1)
				submit = func(d *Devnet) (Transaction, bool, error) { return d.SubmitPQAction(wire) }
			case "revocation":
				f.activate(t)
				wire = pqRevocationWire(t, f, 2, 2, 1)
				submit = func(d *Devnet) (Transaction, bool, error) { return d.SubmitAccountRevocation(wire) }
			}
			assertDetached := func(d *Devnet, result Transaction, stage string) {
				t.Helper()
				before, state, found := d.TransactionWithDurability(result.Hash)
				if !found || (state.Status != "pending_durable" && state.Status != "durable") {
					t.Fatalf("%s unavailable: %+v", stage, state)
				}
				want, err := json.Marshal(before)
				if err != nil {
					t.Fatal(err)
				}
				got, err := json.Marshal(result)
				if err != nil || !bytes.Equal(want, got) {
					t.Fatalf("%s changed receipt: %v", stage, err)
				}
				if len(result.LotFlows) == 0 && len(result.Logs) == 0 {
					t.Fatalf("%s has no mutable data", stage)
				}
				if len(result.LotFlows) > 0 {
					result.LotFlows[0].Amount++
				}
				if len(result.Logs) > 0 {
					result.Logs[0].Data = "changed"
					if len(result.Logs[0].Topics) == 0 {
						t.Fatal("missing topics")
					}
					result.Logs[0].Topics[0] = "changed"
				}
				after, afterState, found := d.TransactionWithDurability(before.Hash)
				actual, err := json.Marshal(after)
				if err != nil || !found || afterState.Status != state.Status || !bytes.Equal(want, actual) {
					t.Fatalf("%s mutated original: status %s -> %s", stage, state.Status, afterState.Status)
				}
			}
			tx, replay, err := submit(f.d)
			if err != nil || replay {
				t.Fatalf("first submission: %v replay=%t", err, replay)
			}
			if kind != "action_stake" {
				assertDetached(f.d, tx, "first pending")
			}
			f.d.ProduceBlock()
			tx, replay, err = submit(f.d)
			if err != nil || !replay {
				t.Fatalf("same original replay: %v replay=%t", err, replay)
			}
			assertDetached(f.d, tx, "mined replay")
			cold, err := NewPersistentDevnet(f.d.cfg, f.d.dataDir)
			if err != nil {
				t.Fatal(err)
			}
			tx, replay, err = submit(cold)
			if err != nil || !replay {
				t.Fatalf("cold original replay: %v replay=%t", err, replay)
			}
			assertDetached(cold, tx, "cold replay")
		})
	}
}

func TestPQRevocationUncertainResultsDoNotAliasLedger(t *testing.T) {
	f := newPQLedger(t)
	f.activate(t)
	wire := pqRevocationWire(t, f, 2, 2, 1)
	unblock := blockSnapshotWrite(t, f.d.snapshotIntegrityMarkerPath()+".tmp")
	defer unblock()
	for attempt := 0; attempt < 2; attempt++ {
		tx, replay, err := f.d.SubmitAccountRevocation(wire)
		if !errors.Is(err, ErrSnapshotDurabilityUncertain) || replay || len(tx.LotFlows) == 0 {
			t.Fatalf("attempt %d lost UNKNOWN: %+v %t %v", attempt, tx, replay, err)
		}
		original, status, found := f.d.TransactionWithDurability(tx.Hash)
		if !found || status.Status != "uncertain" {
			t.Fatal("missing original uncertain receipt")
		}
		amount := original.LotFlows[0].Amount
		tx.LotFlows[0].Amount++
		again, status, found := f.d.TransactionWithDurability(tx.Hash)
		if !found || status.Status != "uncertain" || again.LotFlows[0].Amount != amount {
			t.Fatal("uncertain returned receipt changed original")
		}
	}
}
