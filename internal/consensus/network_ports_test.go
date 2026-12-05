package consensus

import (
	"fmt"
	"strings"
	"testing"
)

func TestEphemeralPortRanges(t *testing.T) {
	maxInt := int(^uint(0) >> 1)
	minInt := -maxInt - 1
	tests := []struct {
		name    string
		options EphemeralNetworkOptions
		count   int
		wantErr bool
	}{
		{"defaults", EphemeralNetworkOptions{BaseP2P: 31656, BaseRPC: 31757, BaseABCI: 31858}, 4, false},
		{"both limits", EphemeralNetworkOptions{BaseP2P: 1024, BaseRPC: 2000, BaseABCI: 65532}, 4, false},
		{"adjacent", EphemeralNetworkOptions{BaseP2P: 1024, BaseRPC: 1028, BaseABCI: 1032}, 4, false},
		{"one per range", EphemeralNetworkOptions{BaseP2P: 1024, BaseRPC: 1025, BaseABCI: 65535}, 1, false},
		{"below minimum", EphemeralNetworkOptions{BaseP2P: 1023, BaseRPC: 2000, BaseABCI: 3000}, 4, true},
		{"crosses maximum", EphemeralNetworkOptions{BaseP2P: 65533, BaseRPC: 2000, BaseABCI: 3000}, 4, true},
		{"above maximum", EphemeralNetworkOptions{BaseP2P: 65536, BaseRPC: 2000, BaseABCI: 3000}, 4, true},
		{"overlap endpoint", EphemeralNetworkOptions{BaseP2P: 31656, BaseRPC: 31659, BaseABCI: 31858}, 4, true},
		{"same range", EphemeralNetworkOptions{BaseP2P: 31656, BaseRPC: 31656, BaseABCI: 31858}, 4, true},
		{"max P2P", EphemeralNetworkOptions{BaseP2P: maxInt, BaseRPC: 2000, BaseABCI: 3000}, 4, true},
		{"max RPC", EphemeralNetworkOptions{BaseP2P: 2000, BaseRPC: maxInt, BaseABCI: 3000}, 4, true},
		{"max ABCI", EphemeralNetworkOptions{BaseP2P: 2000, BaseRPC: 3000, BaseABCI: maxInt}, 4, true},
		{"near max", EphemeralNetworkOptions{BaseP2P: maxInt - 2, BaseRPC: 2000, BaseABCI: 3000}, 4, true},
		{"min int", EphemeralNetworkOptions{BaseP2P: minInt, BaseRPC: 2000, BaseABCI: 3000}, 4, true},
		{"zero count", EphemeralNetworkOptions{BaseP2P: 2000, BaseRPC: 3000, BaseABCI: 4000}, 0, true},
		{"negative count", EphemeralNetworkOptions{BaseP2P: 2000, BaseRPC: 3000, BaseABCI: 4000}, -1, true},
		{"excessive count", EphemeralNetworkOptions{BaseP2P: 2000, BaseRPC: 3000, BaseABCI: 4000}, maxInt, true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			err := validatePortRanges(tc.options, tc.count)
			if (err != nil) != tc.wantErr {
				t.Fatalf("validatePortRanges(%+v, %d) = %v; want error %v", tc.options, tc.count, err, tc.wantErr)
			}
		})
	}
	err := validatePortRanges(EphemeralNetworkOptions{BaseP2P: maxInt, BaseRPC: 2000, BaseABCI: 3000}, 4)
	if err == nil || !strings.Contains(err.Error(), fmt.Sprint(maxInt)) {
		t.Fatalf("overflow error must report the original base, got %v", err)
	}
}
