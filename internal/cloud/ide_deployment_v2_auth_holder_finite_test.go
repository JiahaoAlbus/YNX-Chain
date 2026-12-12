//go:build cloud_auth_v2 && cloud_auth_finite_get

package cloud

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/developerauthority"
)

func TestP04V2FiniteGETHolderRejectsUnadmittedRequest(t *testing.T) {
	const id = "PUBLIC_ORIGINAL_HOLDER_REQUEST"
	r := httptest.NewRequest(http.MethodGet, "/api/v1/ide/deployments/"+id, nil)
	r.Pattern = "GET /api/v1/ide/deployments/{request}"
	r.SetPathValue("request", id)
	if !originalIDEDeploymentReadTarget(r) {
		t.Fatal("fixture is not a selected finite GET")
	}
	source := &developerauthority.OriginalIDEPublicationSourceOwner{}
	principal := developerauthority.Principal{Account: "PUBLIC_ACCOUNT"}
	if err := recheckOriginalIDEFiniteGETHolder(r.Context(), r, source, principal); !errors.Is(err, ErrDenied) {
		t.Fatalf("unadmitted original request: %v", err)
	}
	if err := recheckOriginalIDEFiniteGETHolder(r.Context(), r.Clone(r.Context()), source, principal); !errors.Is(err, ErrDenied) {
		t.Fatalf("unadmitted clone: %v", err)
	}
	if err := recheckOriginalIDEFiniteGETHolder(r.Context(), r, nil, principal); !errors.Is(err, ErrDenied) {
		t.Fatalf("missing original source: %v", err)
	}
	other := httptest.NewRequest(http.MethodPost, "https://cloud.example/other", nil)
	if err := recheckOriginalIDEFiniteGETHolder(context.Background(), other, nil, principal); err != nil {
		t.Fatalf("non-finite route changed: %v", err)
	}
}
