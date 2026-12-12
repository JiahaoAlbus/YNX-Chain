//go:build cloud_auth_finite_get

package cloud

import (
	"errors"
	"github.com/JiahaoAlbus/YNX-Chain/internal/developerauthority"
	"net/http"
)

func isIDEFiniteGETRequestUnavailable(err error) bool {
	return errors.Is(err, developerauthority.ErrFiniteGETNotSupplied)
}

func requiresOriginalIDEReadCleanup(r *http.Request) bool {
	return originalIDEDeploymentReadTarget(r)
}

// Auth may select a child before checking method or exact route. Its original
// selector is deny-only and grants no authority; the handler must retain the
// corresponding cleanup debt before it calls Principal.
func isOriginalIDEFiniteAdmissionAttempt(r *http.Request) bool {
	return developerauthority.SelectsOriginalFiniteGETRequest(r)
}

// Once the finite-GET build is selected, a malformed or changed GET must not
// escape the same-owner check by failing strict route recognition.
func requiresOriginalIDEV2ReadOwner(r *http.Request) bool {
	return r == nil || r.Method == http.MethodGet
}

// A failed normal attachment must not leave an already-held/legacy Source
// authenticating reads behind an unqualified listener. This only denies; no
// public ready flag or setter can manufacture permission or clear this latch.
func (s *Server) RefuseOriginalIDEFiniteGETReads() {
	if s != nil && s.ideDeployments != nil {
		s.ideDeployments.finiteGETRefused = true
	}
}
