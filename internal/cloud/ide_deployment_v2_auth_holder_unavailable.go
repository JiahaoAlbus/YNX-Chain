//go:build cloud_auth_v2 && !cloud_auth_finite_get

package cloud

import (
	"context"
	"net/http"

	"github.com/JiahaoAlbus/YNX-Chain/internal/developerauthority"
)

// Builds without the finite-GET supplier retain their original Auth path.
// This does not admit or enable a V4 receiver.
func recheckOriginalIDEFiniteGETHolder(context.Context, *http.Request, *developerauthority.OriginalIDEPublicationSourceOwner, developerauthority.Principal) error {
	return nil
}
