package kernel

import "net/http"

// These are routing identities, NOT registered-profile or account authority.
// Never strip a prefix and forward to the production consumer: its journal,
// proof client, introspector and cookies belong to a different registration.
const socialM1QAClient = "ynx-social-v1-m1qa-sso-v1"
const socialM1QACallback = "/sso/m1qa/callback"

func socialM1QARoute(path string) (method string, found bool) {
	switch path {
	case "/m1qa/v4/login/status", "/m1qa/v4/login/original", socialM1QACallback, ownDeviceDirectoryQAPath:
		return http.MethodGet, true
	case "/m1qa/v4/login/start", "/m1qa/v4/login/resume",
		"/m1qa/v4/login/account", "/m1qa/v4/login/redeem", "/m1qa/v4/login/cancel",
		"/m1qa/v4/first-device/challenge", "/m1qa/v4/first-device/challenge/cancel",
		"/m1qa/v4/first-device/prepare", "/m1qa/v4/first-device/observe",
		"/m1qa/v4/first-device/finalize", "/m1qa/v4/first-device/source-selection",
		"/m1qa/v4/first-device/source-current", "/m1qa/v4/first-device/storage-register", "/m1qa/v4/first-device/native-core/startup", "/m1qa/v4/first-device/state",
		"/m1qa/v4/first-device/account-capture", "/m1qa/v4/first-device/account-join",
		"/m1qa/v4/contacts/command", "/m1qa/v4/contacts/list", "/m1qa/v4/contacts/history",
		"/m1qa/v4/prekeys/authorize", "/m1qa/v4/prekeys/authorize/query",
		"/m1qa/v4/prekeys/publish", "/m1qa/v4/prekeys/claim":
		return http.MethodPost, true
	default:
		return "", false
	}
}

// Reserve the exact normal routes while no independently bound QA consumer is
// installed. This deliberately does not construct a consumer from a public
// target tuple, reuse prod custody, or advertise successful QA configuration.
// The eventual trusted constructor must replace this dispatch, not wrap prod.
func serveSocialM1QAUnconfigured(w http.ResponseWriter, r *http.Request) bool {
	method, found := socialM1QARoute(r.URL.Path)
	if !found {
		return false
	}
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	status, code := http.StatusServiceUnavailable, "M1QA_BOUND_CONSUMER_REQUIRED"
	if r.URL.EscapedPath() != r.URL.Path || !socialLoginM1QA.acceptsHTTPAuthority(r) {
		status, code = http.StatusBadRequest, "REQUEST_REJECTED"
	} else if r.Method != method {
		w.Header().Set("Allow", method)
		status, code = http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED"
	}
	writeSocialAccountResult(w, status, struct {
		Status              string `json:"status"`
		DeviceAuthorization string `json:"deviceAuthorization"`
	}{code, "REQUIRED"})
	return true
}
