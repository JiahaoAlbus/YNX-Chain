//go:build !(cloud_auth_v2 && cloud_http_v5 && cloud_auth_finite_get && cloud_link_finite_get && securelink_openssl && securelink_reviewed_server_tls && cgo && (darwin || linux))

package main

// Compile-time transport availability only. Never substitute this for the
// original TLS lease, per-request V4 receiver or V5 request admission.
const ideProtectedTransportsCompiled = false
