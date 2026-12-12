//go:build cloud_auth_v2 && cloud_auth_finite_get && cloud_link_finite_get

package main

import (
	"context"
	"testing"
)

func TestIDERuntimeFiniteGETReadOwnerRejectsMissingParents(t *testing.T) {
	if err := attachOriginalIDEFiniteReadOwner(context.Background(), nil, nil); err == nil {
		t.Fatal("missing runtime accepted")
	}
	if err := attachOriginalIDEFiniteReadOwner(context.Background(), &ideRuntimeOwner{}, nil); err == nil {
		t.Fatal("missing original server and catalog accepted")
	}
}
