package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestLocalPublicDebugOnlyForwardsAnonymousCatalog(t *testing.T) {
	called := 0
	h := composeLocalPublicDebugAPI(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called++
		if len(r.Header) != 0 {
			t.Fatal("caller headers reached public handler")
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	for _, tc := range []struct {
		method, url string
		want        int
	}{
		{"GET", "http://10.0.2.2:8095/api/products?q=shoe", 204},
		{"GET", "http://10.0.2.2:8095/api/products/original", 204},
		{"GET", "http://10.0.2.2:8095/api/orders", 404},
		{"POST", "http://10.0.2.2:8095/api/products", 400},
		{"GET", "http://10.0.2.2:8095/api/products/original?session=x", 400},
		{"GET", "http://other.invalid/api/products", 400},
		{"GET", "http://10.0.2.2:8095/api/products/../orders", 404},
	} {
		r := httptest.NewRequest(tc.method, tc.url, nil)
		r.Header.Set("Authorization", "private test value")
		r.Header.Set("Cookie", "private test value")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != tc.want {
			t.Errorf("%s %s: got %d want %d", tc.method, tc.url, w.Code, tc.want)
		}
	}
	if called != 2 {
		t.Fatalf("forwarded %d requests, want 2", called)
	}
}
