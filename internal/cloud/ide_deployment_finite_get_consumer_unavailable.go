//go:build !cloud_auth_v2 || !cloud_auth_finite_get

package cloud

import "net/http"

// Without the concrete combined Auth/finite-GET adapter there is no way to
// prove that a V2 authority owns the request child of a finite GET.
func originalIDEV2ReadOwnerMatches(_ *ideDeploymentService, r *http.Request) bool {
	return !requiresOriginalIDEV2ReadOwner(r)
}
