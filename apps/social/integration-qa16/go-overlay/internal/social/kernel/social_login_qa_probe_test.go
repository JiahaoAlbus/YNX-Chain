//go:build linux || darwin

package kernel

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	cb "github.com/JiahaoAlbus/YNX-Chain/internal/centralbrowserfamily"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Exercise the QA route, not the production login path. No authority, account,
// transport or signer is installed. The real sealed store must stay untouched.
func TestQAOriginalIngressBeforeAuthority(t *testing.T) {
	d, k, _, id := newRotationFixture(t)
	store, err := openSocialLoginTransactionsBoundProfile(d, k, socialLoginM1QA, id)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	before := r160File(t, store)
	c := &SocialLoginConsumer{store: store}
	h := &SocialProductHandler{m1qaLogin: NewSocialLoginHTTPHandler(c)}
	var notices bytes.Buffer
	prior := log.Writer()
	log.SetOutput(&notices)
	defer log.SetOutput(prior)
	key := r160Key(111)
	for _, test := range []struct {
		name, method, path, body, ctype, header string
		code                                    int
		result                                  string
	}{
		{"charset", "POST", "start", `{"intent":"A"}`, "application/json; charset=utf-8", key, 400, "INVALID_LOGIN_INTENT"},
		{"missing", "GET", "original", "", "", "", 400, "INVALID_LOGIN_ORIGINAL"},
		{"wrong_method", "POST", "original", "", "", key, 405, "METHOD_NOT_ALLOWED"},
		{"start", "POST", "start", `{"intent":"A"}`, "application/json", key, 409, "LOGIN_ATTEMPT_REQUIRES_RESOLUTION"},
		{"observe", "GET", "original", "", "", key, 409, "LOGIN_ATTEMPT_REQUIRES_RESOLUTION"},
	} {
		t.Run(test.name, func(t *testing.T) {
			r := httptest.NewRequest(test.method, "https://social.ynxweb4.com/m1qa/v4/login/"+test.path, strings.NewReader(test.body))
			if test.method == http.MethodPost {
				r.Header.Set("Origin", SocialLoginOrigin)
			}
			if test.ctype != "" {
				r.Header.Set("Content-Type", test.ctype)
			}
			if test.header != "" {
				r.Header.Set("X-YNX-Social-Login-Original", test.header)
			}
			w := httptest.NewRecorder()
			h.ServeHTTP(w, r)
			var body map[string]string
			if w.Code != test.code || json.Unmarshal(w.Body.Bytes(), &body) != nil || len(body) != 2 || body["status"] != test.result || body["deviceAuthorization"] != "REQUIRED" || w.Header().Get("Cache-Control") != "no-store" || len(w.Result().Cookies()) != 0 {
				t.Fatalf("QA route mismatch, HTTP %d", w.Code)
			}
			if !bytes.Equal(before, r160File(t, store)) || len(store.records) != 0 || len(c.owners) != 0 {
				t.Fatal("original mutated")
			}
			if test.code != 409 && notices.Len() != 0 {
				t.Fatal("invalid request reached profile check")
			}
		})
	}
	if n := notices.String(); strings.Contains(n, key) || strings.Contains(n, "intent") || strings.Contains(n, "Login-Original") || strings.Count(n, "\n") != 1 || !strings.Contains(n, "M1QA_PROFILE_NOT_CONFIGURED_BEFORE_ADMISSION") {
		t.Fatal("one non-identifying profile notice required")
	}
	if _, e := c.ObserveOriginalStart(context.Background(), key); !errors.Is(e, cb.ErrSocialM1QAProfileNotConfigured) {
		t.Fatal("first cause changed")
	}
	if strings.Count(notices.String(), "\n") != 1 {
		t.Fatal("unbounded notice")
	}
}

func TestQAOriginalNoConsumerAndUnknownPath(t *testing.T) {
	h := &SocialProductHandler{}
	for _, tc := range []struct{ url, code string }{
		{"https://social.ynxweb4.com/m1qa/v4/login/original", "M1QA_BOUND_CONSUMER_REQUIRED"},
		{"https://social.ynxweb4.com/m1qa/v4/login/not-original", "NEW_CORE_REQUIRED"},
	} {
		r := httptest.NewRequest("GET", tc.url, nil)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		var response map[string]string
		if w.Code != 503 || json.Unmarshal(w.Body.Bytes(), &response) != nil || response["status"] != tc.code || w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("wrong fallback")
		}
	}
}

// An invalid current profile is not necessarily an expired one. Do not infer
// account existence or reveal accompanying details to operators or clients.
func TestQAOriginalProfileNoticeBounded(t *testing.T) {
	var buf bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&buf)
	defer log.SetOutput(previous)
	c := new(SocialLoginConsumer)
	for _, e := range []error{context.Canceled, ErrSocialLoginConflict, ErrSocialLoginUnknown, errors.New("private cause"), errors.Join(cb.ErrSocialM1QAProfileInvalid, ErrSocialLoginUnknown)} {
		c.noticeM1QAProfileFailure(e)
	}
	if buf.Len() != 0 {
		t.Fatal("unexpected profile diagnosis")
	}
	c.noticeM1QAProfileFailure(cb.ErrSocialM1QAProfileInvalid)
	c.noticeM1QAProfileFailure(cb.ErrSocialM1QAProfileNotConfigured)
	if !strings.HasSuffix(buf.String(), "M1QA_PROFILE_INVALID_BEFORE_ADMISSION\n") || strings.Count(buf.String(), "\n") != 1 {
		t.Fatal("first profile cause lost")
	}
}
