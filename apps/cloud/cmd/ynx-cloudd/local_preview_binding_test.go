package main

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

func TestCloudLocalPreviewBinding(t *testing.T) {
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	defer r.Close()
	if _, err = w.Write(bytes.Repeat([]byte{0x61}, 32)); err != nil {
		t.Fatal(err)
	}
	b, err := readLocalPreviewBinding(r)
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan bool, 1)
	go b.watch(func() { done <- true })
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !publicPreviewContent(r) && r.Header.Get("Cookie") != "" {
			t.Error("launcher data leaked to product")
		}
		w.WriteHeader(204)
	})
	handler := b.guard(next)
	const page = "/cloud/"
	const share = "/cloud/api/v1/shares/share_1234567890abcdef12345678/content"
	good := "ynx_cloud_local=" + strings.Repeat("61", 32)
	for _, tc := range []struct {
		method, path, cookie string
		want                 int
	}{
		{"GET", page, "", 403}, {"GET", page, good, 204},
		{"GET", page, good + "; " + good, 403}, {"GET", page, "ynx_cloud_local=" + strings.Repeat("62", 32), 403},
		{"POST", page + "api/v1/session/challenge", "", 403},
		{"GET", "/api/v1/objects", "", 403}, {"GET", page + "api/v1/objects", "", 403},
		{"GET", share, "", 204}, {"GET", share + "?query=x", "", 403}, {"GET", share + "/", "", 403},
		{"GET", strings.Replace(share, "share_", "share%5F", 1), "", 403},
		{"GET", strings.TrimSuffix(share, "/content"), "", 403},
		{"HEAD", share, "", 403}, {"POST", share, "", 403}, {"DELETE", share, "", 403},
	} {
		req := httptest.NewRequest(tc.method, tc.path, nil)
		if tc.cookie != "" {
			req.Header.Set("Cookie", tc.cookie)
		}
		resp := httptest.NewRecorder()
		handler.ServeHTTP(resp, req)
		if resp.Code != tc.want {
			t.Errorf("%s %s returned %d, expected %d", tc.method, tc.path, resp.Code, tc.want)
		}
	}
	select {
	case <-done:
		t.Fatal("early parent cancellation")
	default:
	}
	if err = w.Close(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("parent EOF was missed")
	}
}

func TestCloudLocalPreviewBindingRejectsInvalidPipe(t *testing.T) {
	for _, raw := range [][]byte{nil, bytes.Repeat([]byte{1}, 31), make([]byte, 32)} {
		r, w, err := os.Pipe()
		if err != nil {
			t.Fatal(err)
		}
		if _, err = w.Write(raw); err != nil {
			t.Fatal(err)
		}
		if err = w.Close(); err != nil {
			t.Fatal(err)
		}
		if _, err = readLocalPreviewBinding(r); err == nil {
			t.Error("accepted invalid pipe value")
		}
		r.Close()
	}
	f, err := os.CreateTemp(t.TempDir(), "regular")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if _, err = readLocalPreviewBinding(f); err == nil {
		t.Fatal("regular file accepted")
	}
}
