package consensus

import "fmt"

type EphemeralNetworkOptions struct {
	RootDir         string
	BaseP2P         int
	BaseRPC         int
	BaseABCI        int
	ConsensusMaxGas int64
}

func validatePortRanges(options EphemeralNetworkOptions, count int) error {
	// Validate before adding: a caller-supplied base or count can otherwise
	// overflow int and make an invalid range appear to fit in the port space.
	if count < 1 || count > 65535-1024+1 {
		return fmt.Errorf("ephemeral network port count %d is invalid", count)
	}
	seen := map[int]struct{}{}
	for _, base := range []int{options.BaseP2P, options.BaseRPC, options.BaseABCI} {
		if base > 65535 {
			return fmt.Errorf("ephemeral network port base %d exceeds 65535", base)
		}
		if base < 1024 || base > 65535-(count-1) {
			return fmt.Errorf("ephemeral network port range %d-%d is invalid", base, base+count-1)
		}
		end := base + count - 1
		for port := base; port <= end; port++ {
			if _, exists := seen[port]; exists {
				return fmt.Errorf("ephemeral network port %d is reused", port)
			}
			seen[port] = struct{}{}
		}
	}
	return nil
}
