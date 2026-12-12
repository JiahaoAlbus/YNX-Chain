//go:build cloud_auth_v2 && cloud_auth_finite_get

package cloud

import (
	"context"
	"net/http"

	"github.com/JiahaoAlbus/YNX-Chain/internal/developerauthority"
)

// After the original catalog admission, borrow only the same verified Go
// request holder. Its principal is DATA and cannot admit another request or
// stand in for the independently required Node/SDK credential.
func recheckOriginalIDEFiniteGETHolder(ctx context.Context, r *http.Request, source *developerauthority.OriginalIDEPublicationSourceOwner, principal developerauthority.Principal) error {
	if !originalIDEDeploymentReadTarget(r) {
		return nil
	}
	if source == nil {
		return ErrDenied
	}
	held, err := source.ExistingOriginalFiniteGETPrincipal(ctx, r)
	if err != nil || held != principal {
		return ErrDenied
	}
	return nil
}
