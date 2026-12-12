// Build in cmd/wallet-account-lab in an isolated YNX Chain source export.
// Generates disposable consensus state for one public QA address. No wallet key is accepted.
package main

import (
	"flag"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
	"github.com/JiahaoAlbus/YNX-Chain/internal/consensus"
	"log"
	"regexp"
)

func main() {
	var opts consensus.EphemeralNetworkOptions
	owner := flag.String("owner", "", "isolated QA public address")
	flag.StringVar(&opts.RootDir, "output", "", "new disposable network directory")
	flag.IntVar(&opts.BaseRPC, "rpc", 0, "base loopback RPC port")
	flag.IntVar(&opts.BaseABCI, "abci", 0, "base loopback ABCI port")
	flag.IntVar(&opts.BaseP2P, "p2p", 0, "base loopback P2P port")
	flag.Parse()
	if !regexp.MustCompile("^0x[0-9a-f]{40}$").MatchString(*owner) || !consensus.IsNativeAddress(*owner) || opts.RootDir == "" || flag.NArg() != 0 {
		log.Fatal("invalid isolated network inputs")
	}
	validators := []chain.Validator{}
	for _, n := range []string{"primary", "singapore", "silicon_valley", "seoul"} {
		validators = append(validators, chain.Validator{Address: "ynx_validator_" + n, Moniker: "ynx-" + n, VotingPower: 1, Active: true})
	}
	devnet := chain.NewDevnetWithValidators(chain.DefaultNetworkConfig("testnet"), validators)
	if _, err := devnet.Faucet(*owner, 1000); err != nil {
		log.Fatal(err)
	}
	devnet.ProduceBlock()
	migration, err := devnet.ExportConsensusMigrationState()
	if err != nil {
		log.Fatal(err)
	}
	if _, err = consensus.GenerateEphemeralNetwork(migration, opts); err != nil {
		log.Fatal(err)
	}
}
