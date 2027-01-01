//go:build !cloud_auth_v2 || !cloud_http_v5 || !cloud_link_finite_get

package main

import "github.com/JiahaoAlbus/YNX-Chain/internal/developerauthority"

func checkIDERegistrations(c developerauthority.OriginalIDEPublicationSourceConfig) error {
	return errIDERegistrations
}

func registrationFindings(error) []string { return []string{"V13_BUILD_UNAVAILABLE"} }
