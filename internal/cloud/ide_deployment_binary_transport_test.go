//go:build cloud_auth_v2 && cloud_http_v5 && cloud_link_finite_get

package cloud

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type binaryAdmissionCounter struct {
	*publicIDEAuthority
	calls int
}

func (a *binaryAdmissionCounter) Principal(context.Context, *http.Request) (string, error) {
	a.calls++
	return "", ErrDenied
}

func TestIDEOriginalBinaryTransportBeforePrincipal(t *testing.T) {
	s, a, executor, h := publicIDEFixture(t)
	counter := &binaryAdmissionCounter{publicIDEAuthority: a}
	s.ideDeployments.authority = counter
	for _, name := range []string{"X-Ynx-Product-Session-Proof-V5", "x-ynx-product-session-proof-v5"} {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/ide/deployments", strings.NewReader("public"))
		req.Header.Set("X-Deployment-Manifest-Version", "2")
		req.Header[name] = []string{"PUBLIC"}
		out := httptest.NewRecorder()
		h.ServeHTTP(out, req)
		if out.Code != 503 || !strings.Contains(out.Body.String(), "IDE_DEPLOYMENT_V2_ORIGINAL_REQUEST_UNAVAILABLE") || counter.calls != 0 || executor.applies != 0 {
			t.Fatalf("without LINK status=%d principal=%d applies=%d", out.Code, counter.calls, executor.applies)
		}
	}
	// A legacy request stays with its own authority.
	out := httptest.NewRecorder()
	h.ServeHTTP(out, httptest.NewRequest(http.MethodPost, "/api/v1/ide/deployments", nil))
	if out.Code != 403 || counter.calls != 1 {
		t.Fatalf("legacy status=%d principal=%d", out.Code, counter.calls)
	}
}

func TestIDEOriginalBinaryTransportRequiresProofForExecution(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/ide/deployments", nil)
	req.Pattern = "POST /api/v1/ide/deployments"
	req.Header.Set("X-Deployment-Manifest-Version", "2")
	if check, err := captureIDEBinaryTransport(req, false); err != nil || check != nil {
		t.Fatal("DATA preflight unexpectedly selected a binary principal")
	}
	if _, err := captureIDEBinaryTransport(req, true); err == nil {
		t.Fatal("execution selected without the original V5 proof")
	}
	req.Header.Set("X-Ynx-Product-Session-Proof-V5", "PUBLIC")
	req.Header["x-ynx-product-session-proof-v5"] = []string{"PUBLIC"}
	if _, err := captureIDEBinaryTransport(req, true); err != ErrDenied {
		t.Fatal("ambiguous proof reached LINK")
	}
	delete(req.Header, "x-ynx-product-session-proof-v5")
	req.Pattern = "POST /api/v1/ide/deployments/{request}/billing/{period}"
	if _, err := captureIDEBinaryTransport(req, true); err != ErrDenied {
		t.Fatal("binary proof selected for another route")
	}
}
