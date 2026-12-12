package kernel

import (
	"context"
	"net/http"
)

// Private structural target, not a registration receipt or a device capability.
// Zero preserves the existing production tuple and storage format.
type socialLoginProfile uint8

const (
	socialLoginProduction socialLoginProfile = iota
	socialLoginM1QA
)

func (p socialLoginProfile) client() string {
	if p == socialLoginM1QA {
		return socialM1QAClient
	}
	return SocialLoginClient
}
func (p socialLoginProfile) callback() string {
	if p == socialLoginM1QA {
		return socialM1QACallback
	}
	return "/sso/callback"
}
func (p socialLoginProfile) redirect() string { return SocialLoginOrigin + p.callback() }
func (p socialLoginProfile) idCookie() string {
	if p == socialLoginM1QA {
		return "__Host-ynx-social-m1qa-login-id"
	}
	return socialLoginIDCookie
}
func (p socialLoginProfile) bindingCookie() string {
	if p == socialLoginM1QA {
		return "__Host-ynx-social-m1qa-login-binding"
	}
	return socialLoginBindingCookie
}
func (p socialLoginProfile) file() string {
	if p == socialLoginM1QA {
		return "m1qa-login-transactions.sealed"
	}
	return "social-login-transactions.sealed"
}
func (p socialLoginProfile) magic() string {
	if p == socialLoginM1QA {
		return "YNX-SOCIAL-LOGIN-TRANSACTIONS-Q1\n"
	}
	return "YNX-SOCIAL-LOGIN-TRANSACTIONS-V1\n"
}

// Explicit public path -> operation selection. Does not mutate the request,
// forward a rewritten URL, or change the independently fixed Central proof path.
func (p socialLoginProfile) loginPath(path string) string {
	if p == socialLoginProduction {
		if socialLoginHTTPPath(path) {
			return path
		}
		return ""
	}
	switch path {
	case "/m1qa/v4/login/start":
		return "/v4/login/start"
	case "/m1qa/v4/login/resume":
		return "/v4/login/resume"
	case "/m1qa/v4/login/status":
		return "/v4/login/status"
	case "/m1qa/v4/login/original":
		return "/v4/login/original"
	case "/m1qa/v4/login/account":
		return "/v4/login/account"
	case "/m1qa/v4/login/redeem":
		return "/v4/login/redeem"
	case "/m1qa/v4/login/cancel":
		return "/v4/login/cancel"
	case socialM1QACallback:
		return "/sso/callback"
	default:
		return ""
	}
}

func (h *SocialLoginHTTPHandler) loginProfile() socialLoginProfile {
	if h != nil && h.consumer != nil && h.consumer.store != nil {
		return h.consumer.store.profile
	}
	return socialLoginProduction
}

// The protected signer owns its target. This constructor does not assert
// Central registration: callers must obtain the registered signer from the
// approved startup source, never from a request, selector or environment flag.
func newUnregisteredM1QALoginBackendSigner(keyID string, public []byte, capability interface {
	SignEd25519(context.Context, []byte) ([]byte, error)
}) (*SocialLoginProtectedBackendSigner, error) {
	return newSocialLoginBackendSignerForProfile(keyID, public, capability, socialLoginM1QA)
}

func (h *SocialProductHandler) serveM1QA(w http.ResponseWriter, r *http.Request) bool {
	if _, ok := socialM1QARoute(r.URL.Path); !ok {
		return false
	}
	if h != nil && h.m1qaLogin != nil && socialLoginM1QA.loginPath(r.URL.Path) != "" {
		h.m1qaLogin.ServeHTTP(w, r)
		return true
	}
	if h != nil && h.m1qaFirst != nil && (socialLoginM1QA.firstDevicePath(r.URL.Path) != "" || socialLoginM1QA.socialContactPath(r.URL.Path) != "" || socialLoginM1QA.initialPrekeyPath(r.URL.Path) != "" || r.URL.Path == ownDeviceDirectoryQAPath) {
		h.m1qaFirst.Handler(nil).ServeHTTP(w, r)
		return true
	}
	return serveSocialM1QAUnconfigured(w, r)
}

// Transport routing only. This cannot establish login, device trust or a Source
// grant. The QA native endpoint is fixed by the matching native client; browser
// callbacks retain their separately registered canonical redirect authority.
func (p socialLoginProfile) acceptsHTTPAuthority(r *http.Request) bool {
	if r == nil || r.URL == nil || r.TLS == nil {
		return false
	}
	if p != socialLoginProduction && p != socialLoginM1QA {
		return false
	}
	if present, valid := socialPrivateLoopbackQAAuthority(r); present {
		return p == socialLoginM1QA && valid
	}
	if r.Host == "social.ynxweb4.com" {
		return true
	}
	if p != socialLoginM1QA || r.Host != "social-qa.ynxweb4.com:18443" || r.URL.Path == socialM1QACallback {
		return false
	}
	_, known := socialM1QARoute(r.URL.Path)
	return known
}
