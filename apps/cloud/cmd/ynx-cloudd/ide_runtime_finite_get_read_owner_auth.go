//go:build cloud_auth_v2 && cloud_auth_finite_get && cloud_link_finite_get

package main

import (
	"context"

	"github.com/JiahaoAlbus/YNX-Chain/internal/developerauthority"
)

// Called only after the original receiver was retained. Catalog() returns the
// same original pool catalog already bound to the server's Auth authority.
func attachOriginalIDEFiniteReadOwner(ctx context.Context, owner *ideRuntimeOwner, source developerauthority.OriginalSource) error {
	if ctx == nil || ctx.Err() != nil || owner == nil || owner.server == nil || owner.pool == nil {
		return errIDEFiniteGETUnavailable
	}
	catalog, err := owner.pool.Catalog()
	if err != nil || catalog == nil {
		return errIDEFiniteGETUnavailable
	}
	if err = owner.server.AttachOriginalIDEFiniteGETReadOwner(ctx, catalog, source); err != nil {
		return err
	}
	return nil
}
