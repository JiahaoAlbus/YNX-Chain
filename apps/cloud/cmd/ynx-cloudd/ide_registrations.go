//go:build cloud_auth_v2 && cloud_http_v5 && cloud_link_finite_get

package main

import (
	"errors"
	"github.com/JiahaoAlbus/YNX-Chain/internal/authservertls"
	"github.com/JiahaoAlbus/YNX-Chain/internal/developerauthority"
	binary "ynx.local/auth/binary-http-source"
)

func checkIDERegistrations(c developerauthority.OriginalIDEPublicationSourceConfig) error {
	return developerauthority.CheckOriginalCloudV13Registrations(c)
}

// Report only failures identified by the original registration checker.
// The joined error does not identify every successful or skipped selection.
func registrationFindings(err error) []string {
	var codes []string
	for _, v := range []struct {
		target error
		code   string
	}{
		{developerauthority.ErrOriginalVerifierConfiguration, "RELEASE_PIN_UNAVAILABLE"},
		{authservertls.ErrSourceNotSupplied, "TLS_QUALIFICATION_MISSING_OR_AMBIGUOUS"},
		{authservertls.ErrNotSupplied, "TLS_LEASE_MISSING_OR_AMBIGUOUS"},
		{authservertls.ErrSourceDenied, "TLS_BINDING_UNCONFIRMED"},
		{developerauthority.ErrFiniteGETNotSupplied, "V4_RECEIVER_UNAVAILABLE"},
		{binary.ErrOriginalBinaryV5AuthorityUnavailable, "V5_ROOT_UNAVAILABLE"},
		{developerauthority.ErrDenied, "RELEASE_OR_RECEIVER_DENIED"},
		{developerauthority.ErrUnknown, "CHECK_INDETERMINATE"},
	} {
		if errors.Is(err, v.target) {
			codes = append(codes, v.code)
		}
	}
	if len(codes) == 0 {
		return []string{"CHECK_INDETERMINATE"}
	}
	return codes
}
