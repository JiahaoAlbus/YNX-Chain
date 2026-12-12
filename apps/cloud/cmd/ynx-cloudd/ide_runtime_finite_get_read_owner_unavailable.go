//go:build !cloud_auth_v2 || !cloud_auth_finite_get || !cloud_link_finite_get

package main

import (
	"context"

	"github.com/JiahaoAlbus/YNX-Chain/internal/developerauthority"
)

func attachOriginalIDEFiniteReadOwner(context.Context, *ideRuntimeOwner, developerauthority.OriginalSource) error {
	return errIDEFiniteGETUnavailable
}
