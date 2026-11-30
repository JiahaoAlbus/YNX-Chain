package main

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/decred/dcrd/dcrec/secp256k1/v4"
)

func main() {
	output := flag.String("output", "", "new directory for the ephemeral four-validator network")
	migrationPath := flag.String("migration-state", "", "validated unbound YNX migration state")
	localFixture := flag.Bool("local-fixture", false, "create a local-only four-validator migration fixture")
	fixtureBalance := flag.Int64("fixture-balance", 1000, "local-only fixture signer YNXT balance; used only with -local-fixture")
	fixtureAccountPQ := flag.Bool("fixture-account-pq", false, "include a disposable source-registered PQ account; requires -local-fixture")
	fixtureRotatePQ := flag.Bool("fixture-rotate-account-pq", false, "rotate the disposable PQ account in the source ledger; requires -fixture-account-pq")
	fixtureRevokePQ := flag.Bool("fixture-revoke-account-pq", false, "revoke the disposable PQ account in the source ledger; requires -fixture-account-pq")
	consensusMaxGas := flag.Int64("consensus-max-gas", 0, "optional positive CometBFT block max_gas for local evidence; zero keeps the default unlimited profile")
	ephemeral := flag.Bool("ephemeral", false, "required acknowledgement that generated keys are local-only and disposable")
	baseP2P := flag.Int("base-p2p-port", 27656, "first local P2P port")
	baseRPC := flag.Int("base-rpc-port", 27757, "first local RPC port")
	baseABCI := flag.Int("base-abci-port", 27858, "first local ABCI port")
	flag.Parse()
	policy := fixturePQPolicy{register: *fixtureAccountPQ, rotate: *fixtureRotatePQ, revoke: *fixtureRevokePQ}
	if err := run(*output, *migrationPath, *localFixture, *ephemeral, policy, *fixtureBalance, *consensusMaxGas, *baseP2P, *baseRPC, *baseABCI); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(output, migrationPath string, localFixture, ephemeral bool, policy fixturePQPolicy, fixtureBalance, consensusMaxGas int64, baseP2P, baseRPC, baseABCI int) error {
	if !ephemeral {
		return errors.New("-ephemeral acknowledgement is required; generated keys must never be used for remote testnet or custody")
	}
	if strings.TrimSpace(output) == "" {
		return errors.New("-output is required")
	}
	if localFixture == (strings.TrimSpace(migrationPath) != "") {
		return errors.New("choose exactly one of -local-fixture or -migration-state")
	}
	if policy.register && !localFixture {
		return errors.New("-fixture-account-pq requires -local-fixture")
	}
	if policy.rotate && !policy.register {
		return errors.New("-fixture-rotate-account-pq requires -fixture-account-pq")
	}
	if policy.revoke && !policy.register {
		return errors.New("-fixture-revoke-account-pq requires -fixture-account-pq")
	}
	if consensusMaxGas < 0 {
		return errors.New("-consensus-max-gas must be zero or positive")
	}
	var migration chain.ConsensusMigrationState
	var fixtureSigner *secp256k1.PrivateKey
	var err error
	if localFixture {
		if fixtureBalance <= 0 {
			return errors.New("-fixture-balance must be positive")
		}
		migration, fixtureSigner, err = localMigrationFixture(fixtureBalance, policy)
		if fixtureSigner != nil {
			defer fixtureSigner.Zero()
		}
	} else {
		payload, readErr := os.ReadFile(migrationPath)
		if readErr != nil {
			return fmt.Errorf("read migration state: %w", readErr)
		}
		if decodeErr := json.Unmarshal(payload, &migration); decodeErr != nil {
			return fmt.Errorf("decode migration state: %w", decodeErr)
		}
		err = migration.Validate()
	}
	if err != nil {
		return fmt.Errorf("prepare migration state: %w", err)
	}
	manifest, err := consensus.GenerateEphemeralNetwork(migration, consensus.EphemeralNetworkOptions{
		RootDir:         output,
		BaseP2P:         baseP2P,
		BaseRPC:         baseRPC,
		BaseABCI:        baseABCI,
		ConsensusMaxGas: consensusMaxGas,
	})
	if err != nil {
		return err
	}
	completed := false
	defer func() {
		if !completed {
			_ = os.RemoveAll(output)
		}
	}()
	if fixtureSigner != nil {
		signerPath := filepath.Join(output, "fixture-signer.key")
		if err := os.WriteFile(signerPath, fixtureSigner.Serialize(), 0o600); err != nil {
			return fmt.Errorf("write ephemeral fixture signer: %w", err)
		}
		signerAddress, err := consensus.NativeAddress(fixtureSigner.PubKey().SerializeCompressed())
		if err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(output, "fixture-signer-address"), []byte(signerAddress+"\n"), 0o600); err != nil {
			return fmt.Errorf("write ephemeral fixture signer address: %w", err)
		}
	}
	completed = true
	fmt.Printf("ephemeral YNX consensus lab ready: chain=%s validators=%d manifest=%s\n", manifest.ChainID, len(manifest.Nodes), strings.TrimRight(output, "/")+"/network-manifest.json")
	return nil
}

func localMigrationFixture(fixtureBalance int64, policy fixturePQPolicy) (chain.ConsensusMigrationState, *secp256k1.PrivateKey, error) {
	if fixtureBalance <= 0 {
		return chain.ConsensusMigrationState{}, nil, errors.New("local fixture balance must be positive")
	}
	validators := []chain.Validator{
		{Address: "ynx_validator_primary", Moniker: "ynx-primary", VotingPower: 1, Active: true},
		{Address: "ynx_validator_singapore", Moniker: "ynx-singapore", VotingPower: 1, Active: true},
		{Address: "ynx_validator_silicon_valley", Moniker: "ynx-silicon-valley", VotingPower: 1, Active: true},
		{Address: "ynx_validator_seoul", Moniker: "ynx-seoul", VotingPower: 1, Active: true},
	}
	devnet := chain.NewDevnetWithValidators(chain.DefaultNetworkConfig("testnet"), validators)
	fixtureSigner, err := secp256k1.GeneratePrivateKey()
	if err != nil {
		return chain.ConsensusMigrationState{}, nil, err
	}
	fixtureAddress, err := consensus.NativeAddress(fixtureSigner.PubKey().SerializeCompressed())
	if err != nil {
		return chain.ConsensusMigrationState{}, fixtureSigner, err
	}
	if _, err := devnet.Faucet(fixtureAddress, fixtureBalance); err != nil {
		return chain.ConsensusMigrationState{}, fixtureSigner, err
	}
	funded := devnet.ProduceBlock()
	if policy.register {
		if err := registerLocalFixtureAccountPQ(devnet, fixtureSigner, fixtureAddress, funded.Height+1, policy); err != nil {
			return chain.ConsensusMigrationState{}, fixtureSigner, err
		}
	}
	migration, err := devnet.ExportConsensusMigrationState()
	return migration, fixtureSigner, err
}
