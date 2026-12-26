//go:build cloud_link_binary_qa && cloud_auth_v2 && cloud_http_v5 && cloud_link_finite_get && securelink_openssl && securelink_public_server_tls_test && cgo && (linux || darwin)

// Overlay this test into internal/cloud with LINK's separate PUBLIC test
// fixture. Neither the fixture nor these flags belong to the product image.
package cloud

import (
	"net/http/httptest"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/securelink"
)

func TestIDEOriginalBinaryTransportLiveLINK(t *testing.T) {
	s, a, executor, h := publicIDEFixture(t)
	counter := &binaryAdmissionCounter{publicIDEAuthority: a}
	s.ideDeployments.authority = counter
	fixture := securelink.NewPUBLICOriginalServerTLSFixture(t)
	loan := fixture.BeginOriginalBinaryPOST(t)
	defer func() {
		if err := loan.Close(); err != nil {
			t.Error(err)
		}
	}()
	req := loan.OriginalRequest()
	original := req.Context()
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	// This counter only denies. The actual HTTP request must have reached
	// Principal once, without issuing any approval or consuming its body.
	if w.Code != 403 || counter.calls != 1 || executor.applies != 0 || req.Context() != original {
		t.Fatalf("status=%d principal=%d applies=%d", w.Code, counter.calls, executor.applies)
	}
	current, err := captureIDEBinaryTransport(req, true)
	if err != nil || current == nil || !current() {
		t.Fatal("lost original transport", err)
	}
	if err := loan.Close(); err != nil {
		t.Fatal(err)
	}
	if current() {
		t.Fatal("completed request remained current")
	}
}
