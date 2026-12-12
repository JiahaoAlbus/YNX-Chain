package main

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"github.com/JiahaoAlbus/YNX-Chain/internal/ynxbatch"
)

const testnet = "16366ff25bcc73c6bb95d12733be74d1ac885d3daf518ddd0e4bd4438cff243f"

func localProposal(t *testing.T, owner string) proposal {
	t.Helper()
	key, pub, err := ynxbatch.KeyGen()
	if err != nil {
		t.Fatal(err)
	}
	key.Destroy()
	return proposal{testnet, owner, ynxbatch.Version, hex.EncodeToString(pub.PKA), hex.EncodeToString(pub.PKB)}
}

func TestFourHomesOnePreparedFaucetNoRegistration(t *testing.T) {
	tmp := t.TempDir()
	a, b := localProposal(t, "0x2222222222222222222222222222222222222222"), localProposal(t, "0x1111111111111111111111111111111111111111")
	fileA, fileB, lab := filepath.Join(tmp, "a"), filepath.Join(tmp, "b"), filepath.Join(tmp, "lab")
	if err := saveJSON(fileA, a); err != nil {
		t.Fatal(err)
	}
	if err := saveJSON(fileB, b); err != nil {
		t.Fatal(err)
	}
	cfg, err := prepare(lab, 41100, fileA, fileB)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Port != 41112 || cfg.Native != testnet {
		t.Fatal("wrong network")
	}
	if _, err = prepare(lab, 41100, fileA, fileB); err == nil {
		t.Fatal("overwrote current network")
	}
	if _, err = os.Stat(filepath.Join(lab, "freeze")); err != nil {
		t.Fatal(err)
	}
	read := func(path string) []byte {
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
	var m consensus.EphemeralNetworkManifest
	if err = json.Unmarshal(read(filepath.Join(lab, "chain/network-manifest.json")), &m); err != nil || len(m.Nodes) != 4 || m.GenesisHash != cfg.Genesis {
		t.Fatal("bad manifest")
	}
	bound, err := chain.ReadConsensusMigrationState(bytes.NewReader(read(m.MigrationPath)))
	if err != nil {
		t.Fatal(err)
	}
	if bound.StateHash != cfg.State || bound.AccountPolicy == nil || len(bound.AccountPolicy.Records) != 0 {
		t.Fatal("unexpected authorization")
	}
	var funded bool
	for _, acct := range bound.Accounts {
		if acct.Address == a.Owner {
			funded = acct.Balance == 1000 && acct.Nonce == 0
		}
		if acct.Address == b.Owner {
			t.Fatal("receiver already occupied")
		}
	}
	if !funded {
		t.Fatal("sender missing real test Faucet")
	}
	for _, node := range m.Nodes {
		file := filepath.Join(node.Home, "config/genesis.json")
		raw := read(file)
		var doc struct {
			Accounts consensus.PQInitialAccountConfiguration `json:"pq_initial_accounts"`
		}
		if err = json.Unmarshal(raw, &doc); err != nil {
			t.Fatal(err)
		}
		accounts := doc.Accounts.Accounts
		if len(accounts) != 2 || accounts[0].Owner != b.Owner || accounts[0].PreparedFunding != nil || accounts[0].PKB != b.B || accounts[1].Owner != a.Owner || accounts[1].PreparedFunding == nil || accounts[1].PreparedFunding.SourceStateHash != cfg.State || accounts[1].PKA != a.A {
			t.Fatal("wrong pair or funding")
		}
		pins := consensus.ConsensusBootstrapPins{CometGenesisSHA256: cfg.Genesis, OriginalGenesisHash: cfg.Native, MigrationStateHash: cfg.State}
		if _, err = consensus.NewConsensusBootstrap(raw, pins, bound); err != nil {
			t.Fatal(err)
		}
		if _, err = consensus.NewConsensusBootstrap(read(file+".unbound"), pins, bound); err == nil {
			t.Fatal("unbound genesis accepted")
		}
	}
}

func TestWrongPairOrNetworkCannotProvision(t *testing.T) {
	a := localProposal(t, "0x2222222222222222222222222222222222222222")
	tmp := t.TempDir()
	sender := filepath.Join(tmp, "sender")
	if err := saveJSON(sender, a); err != nil {
		t.Fatal(err)
	}
	for name, mutate := range map[string]func(*proposal){
		"same-owner":      func(p *proposal) {},
		"same-keys":       func(p *proposal) { p.Owner = "0x1111111111111111111111111111111111111111" },
		"wrong-network":   func(p *proposal) { p.Network = hex.EncodeToString(bytes.Repeat([]byte{3}, 32)) },
		"truncated":       func(p *proposal) { p.A = p.A[:2] },
		"wrong-algorithm": func(p *proposal) { p.Algorithm = "none" },
	} {
		t.Run(name, func(t *testing.T) {
			candidate := a
			mutate(&candidate)
			file := filepath.Join(tmp, name)
			if err := saveJSON(file, candidate); err != nil {
				t.Fatal(err)
			}
			lab := file + "-network"
			f, r := sender, file
			if name == "wrong-network" {
				f, r = file, ""
			}
			if _, err := prepare(lab, 41100, f, r); err == nil {
				t.Fatal("invalid public assignment accepted")
			}
			if _, err := os.Stat(lab); !os.IsNotExist(err) {
				t.Fatal("invalid inputs wrote state")
			}
		})
	}
}
