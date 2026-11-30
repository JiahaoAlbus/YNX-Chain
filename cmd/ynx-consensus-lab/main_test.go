package main

import (
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
)

func TestLocalMigrationFixtureUsesExplicitBalance(t *testing.T) {
	const balance = int64(100_000)
	migration, signer, err := localMigrationFixture(balance, false)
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
		if _, _, err := localMigrationFixture(balance, false); err == nil {
			t.Fatalf("local fixture accepted balance %d", balance)
		}
	}
}

func TestLocalMigrationFixtureImportsRegisteredPQAccount(t *testing.T) {
	const balance = int64(1000)
	migration, signer, err := localMigrationFixture(balance, true)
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
	err := run(t.TempDir(), "missing-migration.json", false, true, true, 1000, 0, 1, 2, 3)
	if err == nil || err.Error() != "-fixture-account-pq requires -local-fixture" {
		t.Fatalf("external migration was not rejected before reading it: %v", err)
	}
}
