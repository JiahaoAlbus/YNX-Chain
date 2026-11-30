package main

import (
	"crypto/sha256"
	"fmt"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
	"github.com/decred/dcrd/dcrec/secp256k1/v4"
	"github.com/decred/dcrd/dcrec/secp256k1/v4/ecdsa"
)

type fixturePQPolicy struct {
	register bool
	rotate   bool
	revoke   bool
}

// Commit a normal source-ledger registration before exporting the disposable
// lab migration. The generated PQ private keys stay in memory.
func registerLocalFixtureAccountPQ(devnet *chain.Devnet, classic *secp256k1.PrivateKey, owner string, height uint64, steps fixturePQPolicy) error {
	if err := devnet.EnableAccountPQ(height); err != nil {
		return err
	}
	policy, _ := devnet.AccountAuthorization(owner)
	key, public, err := ynxbatch.KeyGen()
	if err != nil {
		return err
	}
	defer key.Destroy()
	intent := ynxauth.RegistrationIntent{
		ChainID: policy.NetworkID, Owner: owner, PKA: public.PKA, PKB: public.PKB,
		NewRevision: 1, LedgerNonce: 1, ActivateAt: height + 1,
	}
	message, err := intent.SigningBytes()
	if err != nil {
		return err
	}
	proof, err := fixturePQProof(key, intent.ChainID, owner, ynxauth.MigrationPurpose, message, false)
	if err != nil {
		return err
	}
	digest := sha256.Sum256(message)
	wire, err := (ynxauth.Migration{
		Intent: intent, NewKeyProof: proof, ClassicPublicKey: classic.PubKey().SerializeCompressed(),
		ClassicSignature: ecdsa.Sign(classic, digest[:]).Serialize(),
	}).Encode()
	if err != nil {
		return err
	}
	if err := commitFixturePQMigration(devnet, wire, height); err != nil {
		return err
	}
	if steps.rotate {
		nextKey, nextPublic, err := ynxbatch.KeyGen()
		if err != nil {
			return err
		}
		defer nextKey.Destroy()
		height++
		intent, err = rotateLocalFixtureAccountPQ(devnet, key, nextKey, nextPublic, intent, height)
		if err != nil {
			return err
		}
		key = nextKey
	}
	if steps.revoke {
		return revokeLocalFixtureAccountPQ(devnet, key, intent, height+1)
	}
	return nil
}

func rotateLocalFixtureAccountPQ(devnet *chain.Devnet, current, next *ynxbatch.PrivateKey, public ynxbatch.PublicKey, prior ynxauth.RegistrationIntent, height uint64) (ynxauth.RegistrationIntent, error) {
	intent := ynxauth.RegistrationIntent{
		ChainID: prior.ChainID, Owner: prior.Owner, PKA: public.PKA, PKB: public.PKB,
		PriorRevision: prior.NewRevision, NewRevision: prior.NewRevision + 1,
		LedgerNonce: prior.LedgerNonce + 1, ActivateAt: height + 1,
	}
	message, err := intent.SigningBytes()
	if err != nil {
		return intent, err
	}
	currentProof, err := fixturePQProof(current, intent.ChainID, intent.Owner, ynxauth.MigrationPurpose, message, true)
	if err != nil {
		return intent, err
	}
	newProof, err := fixturePQProof(next, intent.ChainID, intent.Owner, ynxauth.MigrationPurpose, message, false)
	if err != nil {
		return intent, err
	}
	wire, err := (ynxauth.Migration{Intent: intent, CurrentPQProof: currentProof, NewKeyProof: newProof}).Encode()
	if err != nil {
		return intent, err
	}
	return intent, commitFixturePQMigration(devnet, wire, height)
}

func revokeLocalFixtureAccountPQ(devnet *chain.Devnet, key *ynxbatch.PrivateKey, registration ynxauth.RegistrationIntent, height uint64) error {
	intent := ynxauth.RevocationIntent{
		ChainID: registration.ChainID, Owner: registration.Owner, PKA: registration.PKA, PKB: registration.PKB,
		AuthorizingRevision: registration.NewRevision, ThroughRevision: registration.NewRevision,
		LedgerNonce: registration.LedgerNonce + 1, ExecuteAt: height, RevokeAt: height + 1,
	}
	message, err := intent.SigningBytes()
	if err != nil {
		return err
	}
	proof, err := fixturePQProof(key, intent.ChainID, intent.Owner, ynxauth.RevocationPurpose, message, true)
	if err != nil {
		return err
	}
	wire, err := (ynxauth.Revocation{Intent: intent, CurrentPQProof: proof}).Encode()
	if err != nil {
		return err
	}
	tx, _, err := devnet.SubmitAccountRevocation(wire)
	if err != nil {
		return err
	}
	return commitFixturePQTransaction(devnet, tx, height)
}

func fixturePQProof(key *ynxbatch.PrivateKey, network []byte, owner, purpose string, message []byte, memberWire bool) ([]byte, error) {
	batch, err := ynxbatch.BatchSign(key, ynxbatch.Metadata{
		ChainID: network, Owner: owner, Purpose: purpose,
	}, [][]byte{message}, ynxbatch.SignOptions{Optimized: true})
	if err != nil {
		return nil, err
	}
	defer batch.Discard()
	if !memberWire {
		return batch.WholeWire()
	}
	member, err := ynxbatch.Extract(batch, 0)
	if err != nil {
		return nil, err
	}
	return ynxbatch.EncodeMember(member)
}

func commitFixturePQMigration(devnet *chain.Devnet, wire []byte, height uint64) error {
	tx, _, err := devnet.SubmitAccountMigration(wire)
	if err != nil {
		return err
	}
	return commitFixturePQTransaction(devnet, tx, height)
}

func commitFixturePQTransaction(devnet *chain.Devnet, tx chain.Transaction, height uint64) error {
	committed := devnet.ProduceBlock()
	if committed.Height != height || len(committed.Transactions) != 1 || committed.Transactions[0].Hash != tx.Hash {
		return fmt.Errorf("disposable %s was not committed at source height %d", tx.Type, height)
	}
	return nil
}
