package kernel

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"time"
)

const socialLoginIDCookie = "__Host-ynx-social-login-id"
const socialLoginBindingCookie = "__Host-ynx-social-login-binding"

type SocialLoginHTTPHandler struct{ consumer *SocialLoginConsumer }

func NewSocialLoginHTTPHandler(consumer *SocialLoginConsumer) *SocialLoginHTTPHandler {
	return &SocialLoginHTTPHandler{consumer: consumer}
}

func socialLoginHTTPPath(path string) bool {
	switch path {
	case "/v4/login/start", "/v4/login/resume", "/v4/login/original", "/v4/login/status", "/v4/login/redeem", "/v4/login/cancel", "/v4/login/account", "/sso/callback":
		return true
	default:
		return false
	}
}

func (h *SocialLoginHTTPHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Pragma", "no-cache")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")

	// ServeHTTP requires a verified TLS request at the service boundary. It never
	// trusts forwarded-host/proto headers to establish that boundary. A TLS-terminating
	// deployment must supply a separately authenticated ingress adapter, not relax
	// this test or expose the backend directly. No inventory or binding JSON exists.
	refuse := func(status int, code string) {
		writeSocialAccountResult(w, status, struct {
			Status              string `json:"status"`
			DeviceAuthorization string `json:"deviceAuthorization"`
		}{code, "REQUIRED"})
	}
	path := h.loginProfile().loginPath(r.URL.Path)
	if !socialLoginHTTPPath(path) {
		refuse(http.StatusNotFound, "NOT_FOUND")
		return
	}
	if r.URL.EscapedPath() != r.URL.Path || !h.loginProfile().acceptsHTTPAuthority(r) {
		refuse(http.StatusForbidden, "LOGIN_ORIGIN_NOT_VERIFIED")
		return
	}
	callback := path == "/sso/callback"
	method := http.MethodPost
	if callback || path == "/v4/login/status" || path == "/v4/login/original" {
		method = http.MethodGet
	}
	if r.Method != method {
		w.Header().Set("Allow", method)
		refuse(http.StatusMethodNotAllowed, "METHOD_NOT_ALLOWED")
		return
	}
	if !callback && r.URL.RawQuery != "" || len(r.URL.RawQuery) > 2048 {
		refuse(http.StatusBadRequest, "INVALID_LOGIN_REQUEST")
		return
	}
	origins := r.Header.Values("Origin")
	if len(origins) > 1 || len(origins) == 1 && origins[0] != SocialLoginOrigin || method == http.MethodPost && len(origins) != 1 {
		refuse(http.StatusForbidden, "LOGIN_ORIGIN_NOT_VERIFIED")
		return
	}
	if h == nil || h.consumer == nil {
		refuse(http.StatusServiceUnavailable, "LOGIN_BACKEND_NOT_CONFIGURED")
		return
	}
	id, binding, present, valid := socialLoginRequestCookiesForProfile(r, h.loginProfile())
	if !valid {
		refuse(http.StatusBadRequest, "INVALID_LOGIN_ASSOCIATION")
		return
	}
	keys := r.Header.Values("X-YNX-Social-Login-Original")
	if len(keys) > 1 || len(keys) == 1 && (!socialLoginToken(keys[0]) || path != "/v4/login/start" && path != "/v4/login/original") {
		refuse(http.StatusBadRequest, "INVALID_LOGIN_ORIGINAL")
		return
	}
	if path == "/v4/login/original" {
		if len(keys) != 1 || !socialLoginEmptyHTTPBody(w, r) {
			refuse(http.StatusBadRequest, "INVALID_LOGIN_ORIGINAL")
			return
		}
		// Lookup only. Never Begin/sign/consume or infer not-sent from absence.
		start, err := h.consumer.ObserveOriginalStart(r.Context(), keys[0])
		if err == nil && present && (start.TransactionID() != id || start.CookieBinding() != binding) {
			refuse(http.StatusConflict, "LOGIN_ATTEMPT_REQUIRES_RESOLUTION")
			return
		}
		writeSocialLoginStartResponse(r.Context(), w, start, err, h.loginProfile())
		return
	}
	if path == "/v4/login/start" {
		intent, ok := socialLoginHTTPIntent(w, r)
		if !ok {
			refuse(http.StatusBadRequest, "INVALID_LOGIN_INTENT")
			return
		}
		var start SocialLoginStart
		var err error
		if len(keys) == 1 {
			if present {
				refuse(http.StatusConflict, "LOGIN_ATTEMPT_REQUIRES_RESOLUTION")
				return
			}
			start, err = h.consumer.BeginOriginal(r.Context(), intent, keys[0])
		} else if present {

			view, viewErr := h.consumer.View(r.Context(), id, binding)
			if viewErr != nil || view.Intent != intent {
				refuse(http.StatusConflict, "LOGIN_ATTEMPT_REQUIRES_RESOLUTION")
				return
			}
			start, err = h.consumer.ResumeStart(r.Context(), id, binding)
		} else {
			start, err = h.consumer.Begin(r.Context(), intent)
		}
		writeSocialLoginStartResponse(r.Context(), w, start, err, h.loginProfile())
		return
	}
	if !present {
		refuse(http.StatusForbidden, "LOGIN_ASSOCIATION_REQUIRED")
		return
	}
	if callback {
		if _, err := h.consumer.BindCallback(r.Context(), id, binding, h.loginProfile().redirect()+"?"+r.URL.RawQuery); err != nil {
			refuse(http.StatusConflict, "LOGIN_CALLBACK_NOT_ACCEPTED")
			return
		}

		w.Header().Set("Location", "/#login")
		w.WriteHeader(http.StatusSeeOther)
		return
	}
	if method == http.MethodPost && !socialLoginEmptyHTTPBody(w, r) {
		refuse(http.StatusBadRequest, "INVALID_LOGIN_REQUEST")
		return
	}
	switch path {
	case "/v4/login/resume":
		start, err := h.consumer.ResumeStart(r.Context(), id, binding)
		if err != nil || r.Context().Err() != nil {
			refuse(http.StatusConflict, "LOGIN_ATTEMPT_REQUIRES_RESOLUTION")
			return
		}
		writeSocialAccountResult(w, http.StatusOK, struct {
			AuthorizeURL string `json:"authorizeUrl"`
		}{start.AuthorizeURL()})
	case "/v4/login/status":
		view, err := h.consumer.View(r.Context(

		// Strip code/state from navigation and referrers. Redemption is a separate
		// same-origin POST, never a credential-bearing public redirect.
		), id, binding)
		if err != nil {
			refuse(http.StatusConflict, "LOGIN_ATTEMPT_REQUIRES_RESOLUTION")
			return
		}
		writeSocialAccountResult(w, http.StatusOK, view)
	case "/v4/login/redeem":
		view, err := h.consumer.RedeemAndCapture(r.Context(), id, binding)
		if err != nil {
			refuse(http.StatusConflict, "LOGIN_ATTEMPT_REQUIRES_RESOLUTION")
			return
		}
		writeSocialAccountResult(w, http.StatusOK, view)
	case "/v4/login/account":
		observed, err := h.consumer.ObserveAccountBinding(r.Context(), id, binding)
		if err != nil || r.Context().Err() != nil || !observed.Current(time.Now()) || observed.Subject() == "" {
			refuse(http.StatusConflict, "LOGIN_ACCOUNT_NOT_OBSERVED")
			return
		}
		writeSocialAccountResult(w, http.StatusOK, struct {
			Status              string `json:"status"`
			Subject             string `json:"subject"`
			Generation          uint64 `json:"generation"`
			DeviceAuthorization string `json:"deviceAuthorization"`
		}{"ACCOUNT_OBSERVED", observed.Subject(), observed.Generation(), "REQUIRED"})
	case "/v4/login/cancel":
		if err := h.consumer.Cancel(r.Context(), id, binding); err != nil {
			refuse(http.StatusConflict, "LOGIN_ATTEMPT_REQUIRES_RESOLUTION")
			return
		}

		refuse(http.StatusOK, "LOGIN_LOCALLY_CANCELLED_REMOTE_STATUS_NOT_ASSERTED")
	}
}
func socialLoginRequestCookiesForProfile(r *http.Request, profile socialLoginProfile) (id, binding string, present, valid bool) {
	var ids, bindings int
	for _, cookie := range r.Cookies() {
		switch cookie.Name {
		case profile.idCookie():
			ids++
			id = cookie.Value
		case profile.bindingCookie():
			bindings++
			binding = cookie.Value
		}
	}
	present = ids+bindings != 0
	valid = !present || ids == 1 && bindings == 1 && socialLoginToken(id) && socialLoginToken(binding)
	return
}
func socialLoginSetCookiesForProfile(w http.ResponseWriter, start SocialLoginStart, profile socialLoginProfile) {
	for name, value := range map[string]string{profile.idCookie(): start.TransactionID(), profile.bindingCookie(): start.CookieBinding()} {
		http.SetCookie(w, &http.Cookie{Name: name, Value: value, Path: "/", Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode})
	}
}

// Keep association cookies: cancellation is local; never erase the user's
// route to an unresolved remote attempt or advertise a remote revoke.

func socialLoginHTTPIntent(w http.ResponseWriter, r *http.Request) (SocialLoginIntent, bool) {
	if values := r.Header.Values("Content-Type"); len(values) != 1 || values[0] != "application/json" {
		return "", false
	}
	if r.Body == nil {
		return "", false
	}
	reader := http.MaxBytesReader(w, r.Body, 256)
	defer reader.Close()
	data, err := io.ReadAll(reader)
	if err != nil {
		return "", false
	}
	d := json.NewDecoder(bytes.NewReader(data))
	first, err := d.Token()
	if err != nil || first != json.Delim('{') {
		return "", false
	}
	key, err := d.Token()
	if err != nil || key != "intent" {
		return "", false
	}
	value, err := d.Token()
	intent, ok := value.(string)
	if err != nil || !ok {
		return "", false
	}
	last, err := d.Token()
	if err != nil || last != json.Delim('}') {
		return "", false
	}
	if _, err := d.Token(); err != io.EOF {
		return "", false
	}
	return SocialLoginIntent(intent), socialLoginIntentValid(SocialLoginIntent(intent))
}

func socialLoginEmptyHTTPBody(w http.ResponseWriter, r *http.Request) bool {
	if r.Body == nil {
		return true
	}
	reader := http.MaxBytesReader(w, r.Body, 1)
	defer reader.Close()
	data, err := io.ReadAll(reader)
	return err == nil && len(data) == 0
}
func socialLoginRequestCookies(r *http.Request) (id, binding string, present, valid bool) {
	return socialLoginRequestCookiesForProfile(r, socialLoginProduction)
}
func socialLoginSetCookies(w http.ResponseWriter, start SocialLoginStart) {
	socialLoginSetCookiesForProfile(w, start, socialLoginProduction)
}

// Same normal HTTP start receiving body; errors publish custody only, never URL.
func writeSocialLoginStartResponse(ctx context.Context, w http.ResponseWriter, start SocialLoginStart, err error, profile socialLoginProfile) {
	if start.TransactionID() != "" && start.CookieBinding() != "" {
		socialLoginSetCookiesForProfile(w, start, profile)
	}
	// Keep the original association even when cancellation arrives after the
	// consumer's final check or while publishing its cookies. It is not safe to
	// release navigation or replace an unresolved attempt with a new one.
	if err != nil || ctx == nil || ctx.Err() != nil {
		writeSocialAccountResult(w, http.StatusConflict, struct {
			Status              string `json:"status"`
			DeviceAuthorization string `json:"deviceAuthorization"`
		}{"LOGIN_ATTEMPT_REQUIRES_RESOLUTION", "REQUIRED"})
		return
	}
	writeSocialAccountResult(w, http.StatusOK, struct {
		AuthorizeURL string `json:"authorizeUrl"`
	}{start.AuthorizeURL()})
}
