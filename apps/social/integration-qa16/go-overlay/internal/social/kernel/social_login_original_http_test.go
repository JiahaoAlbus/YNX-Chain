//go:build linux || darwin

package kernel

import (
    "bytes"
    "context"
    "net/http"
    "net/http/httptest"
    "strings"
    "testing"
)

// PUBLIC offline HTTP + real sealed-file controls. Not a deployed TLS,
// registered QA identity, device authorization or two-client acceptance.
func s89HTTP(t *testing.T) (*SocialLoginHTTPHandler, *SocialLoginTransactions) {
    t.Helper()
    store, _, _ := r160Store(t)
    transport := NewSocialLoginFamilyTransport(r160Signer{})
    t.Cleanup(transport.CloseIdleConnections)
    consumer, err := NewSocialLoginConsumer(store, transport)
    if err != nil { t.Fatal(err) }
    t.Cleanup(func() { _ = consumer.CloseAdmission(context.Background()) })
    return NewSocialLoginHTTPHandler(consumer), store
}
func s89Request(method, path, body, key string) *http.Request {
    request := httptest.NewRequest(method, "https://social.ynxweb4.com"+path, strings.NewReader(body))
    request.Header.Set("Origin", SocialLoginOrigin)
    if method == http.MethodPost { request.Header.Set("Content-Type", "application/json") }
    if key != "" { request.Header.Set("X-YNX-Social-Login-Original", key) }
    return request
}
func TestSource89HTTPOriginalRoundTripAndDuplicatePreservesSealedState(t *testing.T) {
    handler, store := s89HTTP(t)
    key := r160Key(30)
    first := httptest.NewRecorder()
    handler.ServeHTTP(first, s89Request(http.MethodPost, "/v4/login/start", "{\"intent\":\"A\"}", key))
    if first.Code != http.StatusOK || len(first.Result().Cookies()) != 2 { t.Fatal("real start not routed", first.Code) }
    before := r160File(t, store)
    observed := httptest.NewRecorder()
    handler.ServeHTTP(observed, s89Request(http.MethodGet, "/v4/login/original", "", key))
    if observed.Code != http.StatusOK || observed.Body.String() != first.Body.String() ||
        strings.Join(observed.Header().Values("Set-Cookie"), "\n") != strings.Join(first.Header().Values("Set-Cookie"), "\n") {
        // Set-Cookie order is intentionally unspecified; compare actual pairs below.
        if observed.Code != http.StatusOK || observed.Body.String() != first.Body.String() { t.Fatal("changed original", observed.Code) }
        a, b := map[string]string{}, map[string]string{}
        for _, c := range first.Result().Cookies() { a[c.Name] = c.Value }
        for _, c := range observed.Result().Cookies() { b[c.Name] = c.Value }
        if len(a) != 2 || len(b) != 2 { t.Fatal("cookie count") }
        for name, value := range a { if b[name] != value { t.Fatal("changed cookie") } }
    }
    duplicate := httptest.NewRecorder()
    handler.ServeHTTP(duplicate, s89Request(http.MethodPost, "/v4/login/start", "{\"intent\":\"A\"}", key))
    if duplicate.Code != http.StatusConflict || len(store.records) != 1 || !bytes.Equal(before, r160File(t, store)) {
        t.Fatal("duplicate changed successful record")
    }
    if observed.Header().Get("Cache-Control") != "no-store" || strings.Contains(observed.Body.String(), key) {
        t.Fatal("private key published or cached")
    }
}
func TestSource89HTTPOriginalGuardsNeverCreateOrOverwrite(t *testing.T) {
    handler, store := s89HTTP(t)
    key := r160Key(31)
    first := httptest.NewRecorder()
    handler.ServeHTTP(first, s89Request(http.MethodPost, "/v4/login/start", "{\"intent\":\"A\"}", key))
    if first.Code != http.StatusOK { t.Fatal(first.Code) }
    before := r160File(t, store)
    cases := []struct { name, method, path, body, key string; status int }{
        {"missing", http.MethodGet, "/v4/login/original", "", "", http.StatusBadRequest},
        {"malformed", http.MethodGet, "/v4/login/original", "", key+"=", http.StatusBadRequest},
        {"wrong-key", http.MethodGet, "/v4/login/original", "", r160Key(32), http.StatusConflict},
        {"query", http.MethodGet, "/v4/login/original?key="+key, "", key, http.StatusBadRequest},
        {"body", http.MethodGet, "/v4/login/original", "x", key, http.StatusBadRequest},
        {"method", http.MethodPost, "/v4/login/original", "", key, http.StatusMethodNotAllowed},
    }
    for _, c := range cases { t.Run(c.name, func(t *testing.T) {
        result := httptest.NewRecorder()
        handler.ServeHTTP(result, s89Request(c.method, c.path, c.body, c.key))
        if result.Code != c.status || len(result.Header().Values("Set-Cookie")) != 0 ||
            len(store.records) != 1 || !bytes.Equal(before, r160File(t, store)) {
            t.Fatal("guard modified original", result.Code)
        }
    }) }
    t.Run("conflicting-cookie", func(t *testing.T) {
        request := s89Request(http.MethodGet, "/v4/login/original", "", key)
        request.AddCookie(&http.Cookie{Name:socialLoginIDCookie, Value:r160Key(33)})
        request.AddCookie(&http.Cookie{Name:socialLoginBindingCookie, Value:r160Key(34)})
        result := httptest.NewRecorder()
        handler.ServeHTTP(result, request)
        if result.Code != http.StatusConflict || len(result.Header().Values("Set-Cookie")) != 0 ||
            !bytes.Equal(before, r160File(t, store)) { t.Fatal("cookie association changed") }
    })
    t.Run("duplicate-header", func(t *testing.T) {
        request := s89Request(http.MethodGet, "/v4/login/original", "", key)
        request.Header.Add("X-YNX-Social-Login-Original", key)
        result := httptest.NewRecorder()
        handler.ServeHTTP(result, request)
        if result.Code != http.StatusBadRequest || !bytes.Equal(before, r160File(t, store)) { t.Fatal("duplicate header accepted") }
    })
}
func TestSource89QARoutingRemainsIsolatedAndUnconfiguredFailsClosed(t *testing.T) {
    const path = "/m1qa/v4/login/original"
    if method, found := socialM1QARoute(path); !found || method != http.MethodGet ||
        socialLoginM1QA.loginPath(path) != "/v4/login/original" || socialLoginProduction.loginPath(path) != "" {
        t.Fatal("QA route leaked or missing")
    }
    request := httptest.NewRequest(http.MethodGet, "https://social-qa.ynxweb4.com:18443"+path, nil)
    result := httptest.NewRecorder()
    if !serveSocialM1QAUnconfigured(result, request) || result.Code != http.StatusServiceUnavailable {
        t.Fatal("unconfigured route advertised success", result.Code)
    }
}
