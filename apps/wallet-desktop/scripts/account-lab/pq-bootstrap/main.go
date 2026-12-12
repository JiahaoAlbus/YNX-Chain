// Prepare a *new*, frozen, loopback-only four-validator Wallet test network.
// No user keys, approvals, registration signatures or transactions are accepted.
package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"sort"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
)

type proposal struct {
	Network   string `json:"chainId"`
	Owner     string `json:"owner"`
	Algorithm string `json:"algorithmVersion"`
	A         string `json:"pkA"`
	B         string `json:"pkB"`
}
type config struct {
	Port    int    `json:"port"`
	Native  string `json:"nativeGenesisHash"`
	Genesis string `json:"cometGenesisSHA256"`
	State   string `json:"migrationStateHash"`
}
type record struct {
	Owner     string `json:"owner"`
	Base      int    `json:"base"`
	Manifest  string `json:"manifest"`
	Migration string `json:"migrationSHA256"`
	Config    config `json:"config"`
}

func digest(raw []byte) string { return fmt.Sprintf("%x", sha256.Sum256(raw)) }

func readProposal(path string) (proposal, error) {
	// Exactly JSON.stringify(pqPublicBindingToRegistrationKeys(publicBinding)).
	var p proposal
	s, err := os.Lstat(path)
	if err != nil || !s.Mode().IsRegular() || s.Size() > 6144 {
		return p, errors.New("bounded public pair file required")
	}
	f, err := os.Open(path)
	if err != nil {
		return p, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, 6145))
	if err != nil || len(b) > 6144 || json.Unmarshal(b, &p) != nil {
		return p, errors.New("invalid public proposal")
	}
	expected, err := json.Marshal(p)
	if err != nil || !bytes.Equal(bytes.TrimSpace(b), expected) || !accountaddress.IsCanonical(p.Owner) || p.Algorithm != ynxbatch.Version {
		return proposal{}, errors.New("must export only the canonical public proposal for the selected Wallet account")
	}
	for _, pair := range []struct {
		value string
		n     int
	}{{p.Network, 32}, {p.A, ynxbatch.PublicKeyASize}, {p.B, ynxbatch.PublicKeyBSize}} {
		decoded, err := hex.DecodeString(pair.value)
		if err != nil || len(decoded) != pair.n || hex.EncodeToString(decoded) != pair.value || bytes.Equal(decoded, make([]byte, pair.n)) {
			return proposal{}, errors.New("invalid network or public key")
		}
	}
	return p, nil
}

func save(path string, raw []byte) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	if _, err = f.Write(raw); err == nil {
		err = f.Sync()
	}
	return errors.Join(err, f.Close())
}
func saveJSON(path string, v any) error {
	raw, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return save(path, append(raw, '\n'))
}

func prepare(directory string, base int, senderFile, receiverFile string) (config, error) {
	var none config
	if directory == "" || base < 38000 || base >= 47980 {
		return none, errors.New("new local directory and port range required")
	}
	sender, err := readProposal(senderFile)
	if err != nil {
		return none, err
	}
	var receiver proposal
	if receiverFile != "" {
		receiver, err = readProposal(receiverFile)
		if err != nil {
			return none, err
		}
		if receiver.Network != sender.Network || receiver.Owner == sender.Owner || receiver.A == sender.A || receiver.B == sender.B {
			return none, errors.New("receiver must have an independent address and pair on the same network")
		}
	}
	validators := []chain.Validator{}
	for _, n := range []string{"primary", "singapore", "silicon_valley", "seoul"} {
		validators = append(validators, chain.Validator{Address: "ynx_validator_" + n, Moniker: "ynx-" + n, VotingPower: 1, Active: true})
	}
	d := chain.NewDevnetWithValidators(chain.DefaultNetworkConfig("testnet"), validators)
	faucet, err := d.Faucet(sender.Owner, 1000)
	if err != nil {
		return none, err
	}
	d.ProduceBlock()
	if err = d.EnableAccountPQ(2); err != nil {
		return none, err
	}
	migration, err := d.ExportConsensusMigrationState()
	if err != nil {
		return none, err
	}
	if sender.Network != migration.OriginalGenesisHash {
		return none, errors.New("proposal belongs to a different network")
	}

	// Never alter a previous network. Keep failed drafts for inspection.
	if err = os.Mkdir(directory, 0700); err != nil {
		return none, err
	}
	abs, err := filepath.Abs(directory)
	if err != nil {
		return none, err
	}
	cwd, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return none, err
	}
	if err = save(filepath.Join(cwd, "freeze"), nil); err != nil {
		return none, err
	}
	root := filepath.Join(cwd, "chain")
	manifest, err := consensus.GenerateEphemeralNetwork(migration, consensus.EphemeralNetworkOptions{RootDir: root, BaseP2P: base, BaseRPC: base + 4, BaseABCI: base + 8})
	if err != nil {
		return none, err
	}
	b, err := os.ReadFile(manifest.MigrationPath)
	if err != nil {
		return none, err
	}
	bound, err := chain.ReadConsensusMigrationState(bytes.NewReader(b))
	if err != nil {
		return none, err
	}
	if len(manifest.Nodes) != 4 || bound.OriginalGenesisHash != sender.Network || bound.StateHash != manifest.MigrationStateHash || bound.AccountPolicy == nil || len(bound.AccountPolicy.Records) != 0 {
		return none, errors.New("unexpected initial account policy or migration")
	}
	a, _ := hex.DecodeString(sender.A)
	k, _ := hex.DecodeString(sender.B)
	funded, err := consensus.PreparePQInitialPreparedFundingBinding(bound, sender.Owner, a, k, faucet.Hash)
	if err != nil {
		return none, err
	}
	accounts := []consensus.PQInitialAccountBinding{funded}
	if receiverFile != "" {
		accounts = append(accounts, consensus.PQInitialAccountBinding{Owner: receiver.Owner, PKA: receiver.A, PKB: receiver.B})
		sort.Slice(accounts, func(i, j int) bool { return accounts[i].Owner < accounts[j].Owner })
	}
	initial := consensus.PQInitialAccountConfiguration{Version: consensus.PQInitialAccountsVersion, NetworkID: sender.Network, EnableAt: "2", BirthFee: "0", Accounts: accounts}
	genesisPath := func(n consensus.EphemeralNetworkNode) string { return filepath.Join(n.Home, "config", "genesis.json") }
	plain, err := os.ReadFile(genesisPath(manifest.Nodes[0]))
	if err != nil {
		return none, err
	}
	if digest(plain) != manifest.GenesisHash {
		return none, errors.New("unexpected original genesis")
	}
	raw, err := consensus.EncodePQInitialAccountGenesis(plain, bound, initial)
	if err != nil {
		return none, err
	}
	pins := consensus.ConsensusBootstrapPins{CometGenesisSHA256: digest(raw), OriginalGenesisHash: bound.OriginalGenesisHash, MigrationStateHash: bound.StateHash}
	for _, node := range manifest.Nodes {
		path := genesisPath(node)
		current, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(current, plain) {
			return none, errors.New("validator Genesis mismatch")
		}
		if err = os.Rename(path, path+".unbound"); err != nil {
			return none, err
		}
		if err = save(path, raw); err != nil {
			return none, err
		}
		current, err = os.ReadFile(path)
		if err != nil {
			return none, err
		}
		if _, err = consensus.NewConsensusBootstrap(current, pins, bound); err != nil {
			return none, err
		}
	}
	manifest.GenesisHash = pins.CometGenesisSHA256
	path := filepath.Join(root, "network-manifest.json")
	if err = os.Rename(path, path+".unbound"); err != nil {
		return none, err
	}
	if err = saveJSON(path, manifest); err != nil {
		return none, err
	}
	encoded, err := os.ReadFile(path)
	if err != nil {
		return none, err
	}
	cfg := config{base + 12, pins.OriginalGenesisHash, pins.CometGenesisSHA256, pins.MigrationStateHash}
	if err = saveJSON(filepath.Join(cwd, "record.json"), record{sender.Owner, base, digest(encoded), digest(b), cfg}); err != nil {
		return none, err
	}
	if err = saveJSON(filepath.Join(cwd, "config.json"), cfg); err != nil {
		return none, err
	}
	return cfg, nil
}

func main() {
	path := flag.String("output", "", "new private test directory")
	base := flag.Int("base", 0, "first of 13 free loopback ports in 38000..47979")
	sender := flag.String("sender", "", "public proposal file, only this test address receives faucet funds")
	receiver := flag.String("receiver", "", "optional independent public proposal, no faucet funds")
	flag.Parse()
	if flag.NArg() != 0 {
		log.Fatal("unexpected arguments")
	}
	cfg, err := prepare(*path, *base, *sender, *receiver)
	if err != nil {
		log.Fatal(err)
	}
	if err = json.NewEncoder(os.Stdout).Encode(cfg); err != nil {
		log.Fatal(err)
	}
}
