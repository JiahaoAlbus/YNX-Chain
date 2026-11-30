package main

import (
	"flag"
	"io"
	"os"
	"reflect"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/bftgateway"
)

func TestPQObserverStartupPins(t *testing.T) {
	pins := bftgateway.PQContractObserverPins{
		CometNodeID: strings.Repeat("1", 40), NativeGenesisHash: strings.Repeat("2", 64),
		CometGenesisSHA256: strings.Repeat("3", 64), MigrationStateHash: strings.Repeat("4", 64),
	}
	allEnv := map[string]string{
		"NODE_ID": pins.CometNodeID, "NATIVE_GENESIS": pins.NativeGenesisHash,
		"COMET_GENESIS": pins.CometGenesisSHA256, "MIGRATION_STATE": pins.MigrationStateHash,
	}
	allFlags := []string{"-pq-observer-node-id=" + pins.CometNodeID, "-pq-observer-native-genesis=" + pins.NativeGenesisHash,
		"-pq-observer-comet-genesis=" + pins.CometGenesisSHA256, "-pq-observer-migration-state=" + pins.MigrationStateHash}
	for _, tc := range []struct {
		name     string
		env      map[string]string
		args     []string
		expected *bftgateway.PQContractObserverPins
		wantErr  string
	}{
		{name: "default-off"},
		{name: "operator-flags", args: allFlags, expected: &pins},
		{name: "service-environment", env: allEnv, expected: &pins},
		{name: "partial-environment", env: map[string]string{"NODE_ID": pins.CometNodeID}, wantErr: "set all four"},
		{name: "empty-environment-variable", env: map[string]string{"NODE_ID": ""}, wantErr: "set all four"},
		{name: "empty-explicit-flag", args: []string{"-pq-observer-node-id="}, wantErr: "observer requires a canonical node ID"},
		{name: "uncanonical-service-pin", env: map[string]string{"NODE_ID": " " + pins.CometNodeID,
			"NATIVE_GENESIS": pins.NativeGenesisHash, "COMET_GENESIS": pins.CometGenesisSHA256, "MIGRATION_STATE": pins.MigrationStateHash},
			wantErr: "observer requires a canonical node ID"},
		{name: "mixed-inputs", env: allEnv, args: []string{"-pq-observer-node-id=" + pins.CometNodeID}, wantErr: "without mixing"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for suffix := range allEnv {
				key := pqObserverEnvPrefix + suffix
				t.Setenv(key, "")
				if err := os.Unsetenv(key); err != nil {
					t.Fatal(err)
				}
				if value, exists := tc.env[suffix]; exists {
					t.Setenv(key, value)
				}
			}
			flags := flag.NewFlagSet("test-gateway", flag.ContinueOnError)
			flags.SetOutput(io.Discard)
			flagPins := registerPQObserverFlags(flags)
			if err := flags.Parse(tc.args); err != nil {
				t.Fatal(err)
			}
			selected, err := pqObserverStartupPins(flags, flagPins)
			if err == nil {
				_, err = bftgateway.New(bftgateway.Config{CometRPCURL: "http://127.0.0.1:1", PQContractObserverPins: selected})
			}
			if tc.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
					t.Fatalf("wrong startup refusal: %v", err)
				}
				return
			}
			if err != nil || !reflect.DeepEqual(selected, tc.expected) {
				t.Fatalf("selected pins changed: %v", err)
			}
		})
	}
}
