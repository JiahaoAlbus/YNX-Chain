//go:build !cloud_auth_v2 || !cloud_http_v5 || !cloud_link_finite_get

package cloud

import "net/http"

// Non-LINK builds retain their existing DATA and legacy request paths.
// Protected deployment startup separately requires all transport tags.
func captureIDEBinaryTransport(*http.Request, bool) (func() bool, error) { return nil, nil }
