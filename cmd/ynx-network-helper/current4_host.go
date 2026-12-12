package main

import (
	"errors"
	"os"
	"path/filepath"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/ownednode"
)

// Only the original qualified package builder may fill BOTH pins. No flag,
// environment variable, page message, path or FD field selects this host.
// Existing C-only25 bundles leave both empty and retain their closed behavior.
var current4HostImageSHA256 string
var current4HostInfoSHA256 string
var accountEngineHostPurpose string

// Empty for every legacy/C25 package; only the original qualified builder
// may opt into the separately versioned inherited fresh-scope transport.
var sourceBrokerHostPurpose string

func openCurrent4Host() (*ownednode.Current4Host, error) {
	if current4HostImageSHA256 == "" && current4HostInfoSHA256 == "" {
		return nil, nil
	}
	if current4HostImageSHA256 == "" || current4HostInfoSHA256 == "" {
		return nil, errors.New("incomplete original Current4 native host package pins")
	}
	executable, err := os.Executable()
	if err != nil {
		return nil, err
	}
	executable, err = filepath.EvalSymlinks(executable)
	if err != nil {
		return nil, err
	}
	return ownednode.OpenBundledCurrent4Host(executable, current4HostImageSHA256, current4HostInfoSHA256)
}
