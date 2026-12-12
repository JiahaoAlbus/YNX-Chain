//go:build linux || darwin

package kernel

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Keep the acceptance boundary shared by /v4/login/start and /m1qa/v4/login/start
// exact. Android must use UTF-8 bytes so that OkHttp does not append a charset.
// This test never contacts the issuer and never grants a device or an identity.
func TestAndroidLoginIntentWire(t *testing.T) {
	for _, intent := range []SocialLoginIntent{SocialLoginIntentA, SocialLoginIntentB, SocialLoginIntentC, SocialLoginIntentD} {
		for _, mime := range []string{"application/json", "application/json; charset=utf-8"} {
			t.Run(string(intent)+"/"+mime, func(t *testing.T) {
				original := `{"intent":"` + string(intent) + `"}`
				req := httptest.NewRequest(http.MethodPost, "https://social.ynxweb4.com/m1qa/v4/login/start", strings.NewReader(original))
				req.Header.Set("Origin", SocialLoginOrigin)
				req.Header.Set("Content-Type", mime)
				if req.ContentLength != 14 {
					t.Fatal("wire body length")
				}
				v, ok := socialLoginHTTPIntent(httptest.NewRecorder(), req)
				want := mime == "application/json"
				if ok != want || (ok && v != intent) || (!ok && v != "") {
					t.Fatalf("unexpected parser result for %q", mime)
				}
			})
		}
	}
}
