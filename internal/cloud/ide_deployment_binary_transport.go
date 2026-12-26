//go:build cloud_auth_v2 && cloud_http_v5 && cloud_link_finite_get

package cloud

import (
	"net/http"
	"strings"

	"github.com/JiahaoAlbus/YNX-Chain/internal/securelink"
)

// An original binary proof selects the V5 branch in Auth even before the
// manifest version is parsed. Never allow it to select another route.
func captureIDEBinaryTransport(r *http.Request, effects bool) (func() bool, error) {
	var proofs []string
	for name, values := range r.Header {
		if strings.EqualFold(name, "X-Ynx-Product-Session-Proof-V5") {
			proofs = append(proofs, values...)
		}
	}
	submit := r.Method == http.MethodPost && r.Pattern == "POST /api/v1/ide/deployments"
	versions := r.Header.Values("X-Deployment-Manifest-Version")
	v2 := submit && len(versions) == 1 && versions[0] == "2"
	if len(proofs) == 0 && !(effects && v2) {
		return nil, nil
	}
	if !v2 || len(proofs) != 1 || proofs[0] == "" {
		return nil, ErrDenied
	}
	before, err := securelink.OriginalCloudBinaryRequestTransport(r)
	if err != nil {
		return nil, err
	}
	return func() bool {
		after, err := securelink.OriginalCloudBinaryRequestTransport(r)
		return err == nil && before == after && r.Context().Err() == nil
	}, nil
}
