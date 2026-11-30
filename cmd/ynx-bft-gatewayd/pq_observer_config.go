package main

import (
	"errors"
	"flag"
	"os"
	"strings"

	"github.com/JiahaoAlbus/YNX-Chain/internal/bftgateway"
)

const pqObserverEnvPrefix = "YNX_BFT_GATEWAY_PQ_OBSERVER_"

func registerPQObserverFlags(flags *flag.FlagSet) *bftgateway.PQContractObserverPins {
	var pins bftgateway.PQContractObserverPins
	flags.StringVar(&pins.CometNodeID, "pq-observer-node-id", "", "independently provisioned private Comet node ID for controlled PQ contract reads")
	flags.StringVar(&pins.NativeGenesisHash, "pq-observer-native-genesis", "", "original native genesis SHA256 for controlled PQ contract reads")
	flags.StringVar(&pins.CometGenesisSHA256, "pq-observer-comet-genesis", "", "exact Comet genesis SHA256 for controlled PQ contract reads")
	flags.StringVar(&pins.MigrationStateHash, "pq-observer-migration-state", "", "bound migration state SHA256 for controlled PQ contract reads")
	return &pins
}

func pqObserverStartupPins(flags *flag.FlagSet, flagPins *bftgateway.PQContractObserverPins) (*bftgateway.PQContractObserverPins, error) {
	var explicitFlags bool
	flags.Visit(func(f *flag.Flag) {
		explicitFlags = explicitFlags || strings.HasPrefix(f.Name, "pq-observer-")
	})

	var envPins bftgateway.PQContractObserverPins
	keys := []struct {
		suffix string
		value  *string
	}{
		{"NODE_ID", &envPins.CometNodeID},
		{"NATIVE_GENESIS", &envPins.NativeGenesisHash},
		{"COMET_GENESIS", &envPins.CometGenesisSHA256},
		{"MIGRATION_STATE", &envPins.MigrationStateHash},
	}
	present := 0
	for _, key := range keys {
		if value, set := os.LookupEnv(pqObserverEnvPrefix + key.suffix); set {
			*key.value = value
			present++
		}
	}
	if present == 0 {
		if explicitFlags {
			return flagPins, nil
		}
		return nil, nil
	}
	if explicitFlags {
		return nil, errors.New("configure PQ observer pins through startup flags or the service environment, without mixing them")
	}
	if present != len(keys) {
		return nil, errors.New("set all four PQ observer service environment variables")
	}
	return &envPins, nil
}
