package main

import (
	"errors"
	"fmt"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/ownednode"
)

// Public runtime intake is explicit local data only. Neither operator-selected
// paths nor SHA-256 values are a publisher, runtime admission or consent.
type runtimeIntakeSelection struct {
	Manifest       string
	ManifestSHA256 string
	Executable     string
	Network        string
	NetworkSHA256  string
}

func (s runtimeIntakeSelection) empty() bool {
	return s.Manifest == "" && s.ManifestSHA256 == "" && s.Executable == "" && s.Network == "" && s.NetworkSHA256 == ""
}
func openRuntimeIntake(s runtimeIntakeSelection) (*ownednode.RuntimeCandidate, *ownednode.RuntimeNetwork, error) {
	if s.empty() {
		return nil, nil, nil
	}
	if s.Manifest == "" || s.ManifestSHA256 == "" || s.Executable == "" || s.Network == "" || s.NetworkSHA256 == "" {
		return nil, nil, errors.New("all five independent public runtime intake fields required")
	}
	network, err := ownednode.OpenRuntimeNetworkSnapshot(s.Network, s.NetworkSHA256)
	if err != nil {
		return nil, nil, fmt.Errorf("independent public network intake rejected: %w", err)
	}
	candidate, err := ownednode.OpenRuntimeCandidate(s.Manifest, s.ManifestSHA256, s.Executable)
	if err != nil {
		return nil, nil, fmt.Errorf("public runtime intake rejected: %w", err)
	}
	if candidate.View().Manifest.Network != network {
		return nil, nil, errors.New("public runtime and independent network do not match")
	}
	return candidate, &network, nil
}

// checkPublicRuntimeIntake reads public files only. Success is consistency,
// never publisher authentication or permission to install or execute.
func checkPublicRuntimeIntake(s runtimeIntakeSelection) error {
	candidate, _, err := openRuntimeIntake(s)
	if err != nil {
		return err
	}
	if candidate == nil {
		return errors.New("public runtime intake required")
	}
	view := candidate.View()
	if view.Authority || view.OriginalReleaseAdmitted || view.Code != "PUBLIC_BYTES_CHECKED_NO_AUTHORITY" {
		return errors.New("unexpected public runtime authority")
	}
	return nil
}

// Each file identity is captured by the native chooser and checked before and
// after the bounded pinned reads; it is not a publisher authentication.
type publicFileIdentity struct {
	Dev   string `json:"dev"`
	Ino   string `json:"ino"`
	Size  string `json:"size"`
	Mtime string `json:"mtime"`
}

func publicFileMatches(path string, want publicFileIdentity) bool {
	got, ok := publicFileIdentityFromPath(path)
	return ok && got == want
}

type publicRuntimeCheckInput struct {
	Manifest           string             `json:"manifest"`
	ManifestSHA256     string             `json:"manifestSHA256"`
	Executable         string             `json:"executable"`
	Network            string             `json:"network"`
	NetworkSHA256      string             `json:"networkSHA256"`
	ManifestIdentity   publicFileIdentity `json:"manifestIdentity"`
	ExecutableIdentity publicFileIdentity `json:"executableIdentity"`
	NetworkIdentity    publicFileIdentity `json:"networkIdentity"`
}

// publicRuntimeSummary is data from the exact checked bytes, not a release grant.
type publicRuntimeSummary struct {
	ManifestSHA256 string `json:"manifestSHA256"`
	ReleaseVersion string `json:"releaseVersion"`
	ArtifactSHA256 string `json:"artifactSHA256"`
	NetworkID32    string `json:"networkId32"`
	NativeChainID  string `json:"nativeChainId"`
	CometChainID   string `json:"cometChainId"`
}
type publicRuntimeCheckResult struct {
	Selection publicRuntimeCheckInput `json:"selection"`
	Summary   publicRuntimeSummary    `json:"summary"`
}

func checkBoundPublicRuntime(in publicRuntimeCheckInput) (publicRuntimeCheckResult, error) {
	var empty publicRuntimeCheckResult
	matches := func() bool {
		return publicFileMatches(in.Manifest, in.ManifestIdentity) && publicFileMatches(in.Executable, in.ExecutableIdentity) && publicFileMatches(in.Network, in.NetworkIdentity)
	}
	if !matches() {
		return empty, errors.New("selected public file identity changed")
	}
	s := runtimeIntakeSelection{Manifest: in.Manifest, ManifestSHA256: in.ManifestSHA256, Executable: in.Executable, Network: in.Network, NetworkSHA256: in.NetworkSHA256}
	candidate, network, err := openRuntimeIntake(s)
	if err != nil {
		return empty, err
	}
	if candidate == nil || network == nil {
		return empty, errors.New("public runtime intake required")
	}
	view := candidate.View()
	if view.Authority || view.OriginalReleaseAdmitted || view.Code != "PUBLIC_BYTES_CHECKED_NO_AUTHORITY" {
		return empty, errors.New("unexpected public runtime authority")
	}
	if _, err := ownednode.OpenRuntimeNetworkSnapshot(in.Network, in.NetworkSHA256); err != nil || !matches() {
		return empty, errors.New("selected public file changed during check")
	}
	m := view.Manifest
	return publicRuntimeCheckResult{Selection: in, Summary: publicRuntimeSummary{ManifestSHA256: view.ManifestSHA256, ReleaseVersion: m.ReleaseVersion, ArtifactSHA256: m.ArtifactSHA256, NetworkID32: network.NetworkID32, NativeChainID: network.NativeChainID, CometChainID: network.CometChainID}}, nil
}
