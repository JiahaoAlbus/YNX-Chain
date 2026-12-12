package ownednode

import "strconv"

// validRuntimeNetwork validates the same full independent network tuple used
// by public runtime intake. A tuple and its hash are data, not publisher trust.
func validRuntimeNetwork(n RuntimeNetwork) bool {
	chainID, err := strconv.ParseUint(n.NativeChainID, 10, 64)
	return lowerHex(n.NetworkID32, 32) && lowerHex(n.NativeGenesisSHA256, 32) && lowerHex(n.CometGenesisSHA256, 32) && err == nil && chainID > 0 && strconv.FormatUint(chainID, 10) == n.NativeChainID && runtimeText(n.CometChainID, 128)
}

// OpenRuntimeNetworkSnapshot reads independently selected local public network
// metadata with an independently supplied exact SHA-256. It does not fetch,
// create files, establish an issuer, or authorize a runtime or node operation.
func OpenRuntimeNetworkSnapshot(path, pin string) (RuntimeNetwork, error) {
	var network RuntimeNetwork
	raw, _, err := readRuntimePublic(path, pin, 16<<10, nil)
	if err != nil {
		return network, err
	}
	if strictRecord(raw, &network) != nil || !validRuntimeNetwork(network) {
		return RuntimeNetwork{}, ErrRuntimeManifest
	}
	return network, nil
}
