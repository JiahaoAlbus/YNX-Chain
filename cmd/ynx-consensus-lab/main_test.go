package main

import (
	"bytes"
	"context"
	"encoding/json"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	abci "github.com/cometbft/cometbft/abci/types"
)

func TestLocalMigrationFixtureUsesExplicitBalance(t *testing.T) {
	const balance = int64(100_000)
	migration, signer, err := localMigrationFixture(balance, fixturePQPolicy{})
	if err != nil {
		t.Fatal(err)
	}
	if signer == nil {
		t.Fatal("local migration fixture did not return its disposable signer")
	}
	defer signer.Zero()
	if migration.AccountPolicy != nil {
		t.Fatal("the default local fixture enabled PQ account policy")
	}
	if err := migration.Validate(); err != nil {
		t.Fatalf("local migration fixture is invalid: %v", err)
	}
	address, err := consensus.NativeAddress(signer.PubKey().SerializeCompressed())
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, account := range migration.Accounts {
		if account.Address != address {
			continue
		}
		found = true
		if account.Balance != balance || account.Nonce != 0 {
			t.Fatalf("unexpected fixture signer account: %+v", account)
		}
	}
	if !found {
		t.Fatalf("fixture signer account %s is missing", address)
	}
}

func TestLocalMigrationFixtureRejectsNonPositiveBalance(t *testing.T) {
	for _, balance := range []int64{0, -1} {
		if _, _, err := localMigrationFixture(balance, fixturePQPolicy{}); err == nil {
			t.Fatalf("local fixture accepted balance %d", balance)
		}
	}
}

func TestLocalMigrationFixtureImportsRegisteredPQAccount(t *testing.T) {
	const balance = int64(1000)
	migration, signer, err := localMigrationFixture(balance, fixturePQPolicy{register: true})
	if signer != nil {
		defer signer.Zero()
	}
	if err != nil {
		t.Fatal(err)
	}
	if err := migration.Validate(); err != nil {
		t.Fatal(err)
	}
	owner, err := consensus.NativeAddress(signer.PubKey().SerializeCompressed())
	if err != nil {
		t.Fatal(err)
	}
	policy := migration.AccountPolicy
	if policy == nil || len(policy.Records) != 1 || len(policy.Revocations) != 0 {
		t.Fatal("migration lost the single committed PQ registration")
	}
	record := policy.Records[0]
	if record.Owner != owner || record.Revision != 1 || record.LedgerNonce != 1 ||
		record.RegisteredAt != migration.Height || record.ActiveFrom != migration.Height+1 || policy.EnableAt != migration.Height {
		t.Fatalf("migration changed the original account or registration coordinates: height=%d revision=%d registered=%d active=%d",
			migration.Height, record.Revision, record.RegisteredAt, record.ActiveFrom)
	}
	for _, account := range migration.Accounts {
		if account.Address == owner {
			if account.Balance != balance-1 || account.Nonce != 1 {
				t.Fatal("source registration effects were not retained in the migration")
			}
			return
		}
	}
	t.Fatal("source registration owner is absent from the migration")
}

func TestFixtureAccountPQRequiresLocalFixture(t *testing.T) {
	err := run(t.TempDir(), "missing-migration.json", false, true, fixturePQPolicy{register: true}, 1000, 0, 1, 2, 3)
	if err == nil || err.Error() != "-fixture-account-pq requires -local-fixture" {
		t.Fatalf("external migration was not rejected before reading it: %v", err)
	}
}

func TestFixtureAccountRevocationRequiresRegistration(t *testing.T) {
	err := run(t.TempDir(), "", true, true, fixturePQPolicy{revoke: true}, 1000, 0, 1, 2, 3)
	if err == nil || err.Error() != "-fixture-revoke-account-pq requires -fixture-account-pq" {
		t.Fatalf("revocation fixture accepted an unregistered account configuration: %v", err)
	}
}

func TestLocalMigrationFixtureImportsRevokedPQAccount(t *testing.T) {
	const balance = int64(1000)
	migration, signer, err := localMigrationFixture(balance, fixturePQPolicy{register: true, revoke: true})
	if signer != nil {
		defer signer.Zero()
	}
	if err != nil {
		t.Fatal(err)
	}
	if err := migration.Validate(); err != nil {
		t.Fatal(err)
	}
	owner, err := consensus.NativeAddress(signer.PubKey().SerializeCompressed())
	if err != nil {
		t.Fatal(err)
	}
	policy := migration.AccountPolicy
	if policy == nil || policy.Version != ynxauth.PolicyRevocationVersion || len(policy.Records) != 1 || len(policy.Revocations) != 1 {
		t.Fatal("migration lost the registration or terminal revocation")
	}
	record, revoked := policy.Records[0], policy.Revocations[0]
	if record.Owner != owner || revoked.Owner != owner || record.RegisteredAt+1 != revoked.RegisteredAt ||
		record.ActiveFrom != revoked.RegisteredAt || revoked.RegisteredAt != migration.Height ||
		revoked.RevokedFrom != migration.Height+1 || revoked.AuthorizingRevision != record.Revision ||
		revoked.ThroughRevision != record.Revision || revoked.LedgerNonce != 2 {
		t.Fatal("migration changed the source registration and revocation coordinates")
	}
	app, err := consensus.NewApplication(migration)
	if err != nil {
		t.Fatal(err)
	}
	response, err := app.Query(context.Background(), &abci.RequestQuery{Path: consensus.PQWalletAuthorizationPath + owner})
	if err != nil || response.Code != 0 {
		t.Fatalf("read imported PQ revocation: %v (%v)", response, err)
	}
	var view consensus.PQWalletAccountView
	if err := json.Unmarshal(response.Value, &view); err != nil {
		t.Fatal(err)
	}
	if err := consensus.ValidatePQWalletAccountView(view, owner); err != nil {
		t.Fatal(err)
	}
	if view.CommittedHeight != int64(migration.Height) || view.LedgerNonce != 2 ||
		view.CommittedAuthorizationStatus != "revocation_pending" || !view.CommittedPQSigningEnabled ||
		view.AuthorizationStatus != "revoked" || view.PQSigningEnabled ||
		view.Policy == nil || len(view.Policy.Revocations) != 1 || view.Policy.Revocations[0] != revoked {
		t.Fatal("imported policy did not preserve the pending-to-revoked boundary")
	}
	for _, account := range migration.Accounts {
		if account.Address == owner {
			if account.Balance != balance-2 || account.Nonce != 2 {
				t.Fatal("source revocation effects were not retained in the migration")
			}
			return
		}
	}
	t.Fatal("source revocation owner is absent from the migration")
}

func TestFixtureAccountRotationRequiresRegistration(t *testing.T) {
	err := run(t.TempDir(), "", true, true, fixturePQPolicy{rotate: true}, 1000, 0, 1, 2, 3)
	if err == nil || err.Error() != "-fixture-rotate-account-pq requires -fixture-account-pq" {
		t.Fatalf("rotation fixture accepted an unregistered account configuration: %v", err)
	}
}

func TestLocalMigrationFixtureImportsRotatedPQAccount(t *testing.T) {
	const balance = int64(1000)
	for _, scenario := range []struct {
		name   string
		revoke bool
	}{
		{name: "rotation"},
		{name: "rotation-then-revocation", revoke: true},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			migration, signer, err := localMigrationFixture(balance, fixturePQPolicy{
				register: true, rotate: true, revoke: scenario.revoke,
			})
			if signer != nil {
				defer signer.Zero()
			}
			if err != nil {
				t.Fatal(err)
			}
			if err := migration.Validate(); err != nil {
				t.Fatal(err)
			}
			owner, err := consensus.NativeAddress(signer.PubKey().SerializeCompressed())
			if err != nil {
				t.Fatal(err)
			}
			policy := migration.AccountPolicy
			if policy == nil || len(policy.Records) != 2 {
				t.Fatal("migration lost the source registration or rotation")
			}
			original, rotated := policy.Records[0], policy.Records[1]
			if original.Owner != owner || rotated.Owner != owner || original.Revision != 1 || rotated.Revision != 2 ||
				original.LedgerNonce != 1 || rotated.LedgerNonce != 2 || rotated.RegisteredAt != original.ActiveFrom ||
				rotated.ActiveFrom != rotated.RegisteredAt+1 || bytes.Equal(original.PKA, rotated.PKA) || bytes.Equal(original.PKB, rotated.PKB) {
				t.Fatal("source rotation lost a distinct key pair or changed the activation boundary")
			}
			before, beforeOK := policy.PolicyAt(owner, rotated.RegisteredAt)
			after, afterOK := policy.PolicyAt(owner, rotated.ActiveFrom)
			if !beforeOK || !afterOK || before.Revision != 1 || after.Revision != 2 {
				t.Fatal("historical and current key revisions were not preserved")
			}
			nonce := uint64(2)
			if scenario.revoke {
				nonce = 3
				if len(policy.Revocations) != 1 || policy.Revocations[0].AuthorizingRevision != 2 ||
					policy.Revocations[0].ThroughRevision != 2 || policy.Revocations[0].LedgerNonce != nonce {
					t.Fatal("revocation was not authorized by the rotated pair")
				}
			} else if len(policy.Revocations) != 0 || rotated.RegisteredAt != migration.Height {
				t.Fatal("rotation-only fixture changed the source checkpoint")
			}
			for _, account := range migration.Accounts {
				if account.Address == owner {
					if account.Nonce != nonce || account.Balance != balance-int64(nonce) {
						t.Fatal("rotation or revocation effects were not retained in the source account")
					}
					return
				}
			}
			t.Fatal("rotation owner is absent from the migration")
		})
	}
}
