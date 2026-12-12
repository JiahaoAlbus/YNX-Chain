//go:build !cloud_auth_finite_get

package cloud

import "net/http"

func isIDEFiniteGETRequestUnavailable(error) bool            { return false }
func requiresOriginalIDEReadCleanup(*http.Request) bool      { return false }
func requiresOriginalIDEV2ReadOwner(*http.Request) bool      { return false }
func isOriginalIDEFiniteAdmissionAttempt(*http.Request) bool { return false }

// Existing pre-V4 compositions keep their own legacy authorization boundary.
// They do not have the new normal finite-GET factory or its activation path.
func (s *Server) RefuseOriginalIDEFiniteGETReads() {}
