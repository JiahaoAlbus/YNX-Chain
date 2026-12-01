package api

import (
	"crypto/sha256"
	"encoding/hex"
	"strconv"

	"github.com/JiahaoAlbus/YNX-Chain/internal/accountaddress"
	"github.com/JiahaoAlbus/YNX-Chain/internal/chain"
)

const nativeIdentityProjectionVersion = "ynx-native-identity-projection-v1"

var nativeFaucetDisplayAddress = nativeSystemDisplayAddress(chain.FaucetAddress)

// projectNativeEVMIdentity preserves real account payloads. Native system identifiers
// have no Ethereum signing key; their stable domain-separated digest is a
// display-only address, never an account alias accepted by the ledger.
func projectNativeEVMIdentity(identity string) (address string, system bool) {
	if identity == chain.FaucetAddress {
		return nativeFaucetDisplayAddress, true
	}
	if accountaddress.IsCanonical(identity) {
		return identity, false
	}
	if address, err := accountaddress.Normalize(identity); err == nil {
		return address, false
	}
	return nativeSystemDisplayAddress(identity), true
}

func nativeSystemDisplayAddress(identity string) string {
	digest := sha256.Sum256([]byte("YNX_NATIVE_IDENTITY_PROJECTION_V1\x00" + identity))
	return "0x" + hex.EncodeToString(digest[12:])
}

func projectNativeEVMRecipient(identity string) (address any, system bool) {
	if identity == "" {
		return nil, false
	}
	addr, system := projectNativeEVMIdentity(identity)
	return addr, system
}

type nativeTransactionMetadata struct {
	Amount             string                 `json:"amountYNXT"`
	Fee                string                 `json:"feeYNXT"`
	From               string                 `json:"from"`
	IdentityProjection nativeIdentityMetadata `json:"identityProjection"`
	Nonce              string                 `json:"nonce"`
	To                 string                 `json:"to"`
	Type               string                 `json:"type"`
}

type nativeIdentityMetadata struct {
	FromSystemIdentity            bool   `json:"fromSystemIdentity"`
	SystemAddressDomain           string `json:"systemAddressDomain"`
	SystemAddressScheme           string `json:"systemAddressScheme"`
	SystemAddressesAreDisplayOnly bool   `json:"systemAddressesAreDisplayOnly"`
	ToSystemIdentity              bool   `json:"toSystemIdentity"`
	Version                       string `json:"version"`
}

func nativeTransactionProjectionWithIdentities(tx chain.Transaction, fromSystem, toSystem bool) nativeTransactionMetadata {
	return nativeTransactionMetadata{
		Type: tx.Type, From: tx.From, To: tx.To,
		Amount: strconv.FormatInt(tx.Amount, 10), Fee: strconv.FormatInt(tx.Fee, 10), Nonce: hexQuantity(tx.Nonce),
		IdentityProjection: nativeIdentityMetadata{
			FromSystemIdentity:            fromSystem,
			SystemAddressDomain:           "YNX_NATIVE_IDENTITY_PROJECTION_V1",
			SystemAddressScheme:           "last-20-bytes-sha256-nul-domain-exact-native-identity",
			SystemAddressesAreDisplayOnly: true,
			ToSystemIdentity:              toSystem,
			Version:                       nativeIdentityProjectionVersion,
		},
	}
}
