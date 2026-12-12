//go:build cloud_auth_finite_get

package cloud

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestP04FiniteGETRejectsNonGETProofBeforePrincipal(t *testing.T) {
	s, _, _, _ := publicIDEFixture(t)
	a := &publicIDEReadHandlerRelease{publicIDEAuthority: publicIDEAuthority{principal: "PUBLIC_TEST_ACCOUNT"}, t: t}
	s.ideDeployments.authority = a
	r := httptest.NewRequest(http.MethodPost, "/api/v1/ide/deployments", nil)
	// Exercise Auth's case-insensitive header selection, including empty DATA.
	r.Header["x-Ynx-Product-Session-Proof-v4"] = []string{""}
	out := httptest.NewRecorder()
	s.Handler().ServeHTTP(out, r)
	if out.Code != 400 || a.principalCalls != 0 || a.releases != 0 || !s.OriginalIDEReadCleanupComplete() {
		t.Fatal("non-GET V4 proof entered Principal or left a child", out.Code, a.principalCalls, a.releases)
	}
	normal := httptest.NewRequest(http.MethodPost, "/api/v1/ide/deployments", nil)
	s.Handler().ServeHTTP(httptest.NewRecorder(), normal)
	if a.principalCalls != 1 {
		t.Fatal("ordinary POST no longer reached its original admission")
	}
}

type publicFiniteRuntimeAuthority struct {
	*publicIDERuntimeAuthority
	calls int
}

func (a *publicFiniteRuntimeAuthority) AuthorizeProjectRuntime(ctx context.Context, r *http.Request, op IDEDeploymentOperation, origin string) error {
	a.calls++
	return a.publicIDERuntimeAuthority.AuthorizeProjectRuntime(ctx, r, op, origin)
}

func TestP04FiniteGETRuntimeCannotSelectUnownedChild(t *testing.T) {
	s, original, executor, h, host := publicIDERuntimeFixture(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("PUBLIC_RUNTIME")) }))
	a := &publicFiniteRuntimeAuthority{publicIDERuntimeAuthority: original}
	s.ideDeployments.authority = a
	requests := []*http.Request{
		httptest.NewRequest(http.MethodGet, "https://"+host+"/api/v1/ide/deployments/request_original_123456", nil),
		httptest.NewRequest(http.MethodPost, "https://"+host+"/app", nil),
	}
	requests[1].Header["x-Ynx-Product-Session-Proof-v4"] = []string{""}
	for _, r := range requests {
		out := httptest.NewRecorder()
		h.ServeHTTP(out, r)
		if out.Code != 403 || a.calls != 0 || executor.roundTrips != 0 {
			t.Fatal("runtime selected an unowned finite child", r.Method, out.Code, a.calls, executor.roundTrips)
		}
	}
	ordinary := httptest.NewRequest(http.MethodGet, "https://"+host+"/app", nil)
	out := httptest.NewRecorder()
	h.ServeHTTP(out, ordinary)
	if out.Code != 200 || a.calls == 0 || executor.roundTrips != 1 {
		t.Fatal("ordinary project runtime path stopped working", out.Code, a.calls, executor.roundTrips)
	}
}
