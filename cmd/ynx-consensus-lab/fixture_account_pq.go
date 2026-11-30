package main

import (
	"crypto/sha256"
	"errors"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxauth"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
	"github.com/decred/dcrd/dcrec/secp256k1/v4"
	"github.com/decred/dcrd/dcrec/secp256k1/v4/ecdsa"
)

// Commit a normal source-ledger registration before exporting the disposable
// lab migration. The generated PQ private key stays in memory.
func registerLocalFixtureAccountPQ(devnet *chain.Devnet, classic *secp256k1.PrivateKey, owner string, height uint64) error {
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
	batch, err := ynxbatch.BatchSign(key, ynxbatch.Metadata{
		ChainID: intent.ChainID, Owner: owner, Purpose: ynxauth.MigrationPurpose,
	}, [][]byte{message}, ynxbatch.SignOptions{Optimized: true})
	if err != nil {
		return err
	}
	defer batch.Discard()
	proof, err := batch.WholeWire()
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
	tx, _, err := devnet.SubmitAccountMigration(wire)
	if err != nil {
		return err
	}
	committed := devnet.ProduceBlock()
	if committed.Height != height || len(committed.Transactions) != 1 || committed.Transactions[0].Hash != tx.Hash {
		return errors.New("disposable PQ account registration was not committed at the source height")
	}
	return nil
}
