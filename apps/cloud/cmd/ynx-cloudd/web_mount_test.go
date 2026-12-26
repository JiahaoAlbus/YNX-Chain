package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/cloud"
)

func TestCloudStandaloneWebMount(t *testing.T) {
	root := t.TempDir()
	s, err := cloud.New(cloud.Config{StatePath: filepath.Join(root, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	ui := t.TempDir()
	if err = os.WriteFile(filepath.Join(ui, "index.html"), []byte("PUBLIC Web"), 0600); err != nil {
		t.Fatal(err)
	}
	api := cloud.NewServer(s)
	h := api.WrapIDEProjectRuntime(cloud.SecureHandler(cloudHTTPMux(api.Handler(), ui, t.TempDir())))
	request := func(method, path string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader("{}"))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	if w := request("GET", "/cloud/"); w.Code != 200 || w.Body.String() != "PUBLIC Web" {
		t.Fatalf("static UI: %d", w.Code)
	}
	for _, op := range []struct{ method, route string }{
		{"GET", "session"}, {"GET", "objects?limit=5"}, {"GET", "quota"},
		{"POST", "session/challenge"}, {"POST", "objects"}, {"DELETE", "session"},
	} {
		t.Run(op.method+"-"+op.route, func(t *testing.T) {
			direct := request(op.method, "/api/v1/"+op.route)
			web := request(op.method, "/cloud/api/v1/"+op.route)
			if direct.Code < 400 || direct.Code == 404 || web.Code != direct.Code ||
				web.Header().Get("Location") != "" || !json.Valid(web.Body.Bytes()) ||
				!strings.HasPrefix(web.Header().Get("Content-Type"), "application/json") {
				t.Fatalf("direct=%d web=%d body=%s", direct.Code, web.Code, web.Body.String())
			}
		})
	}
}

func TestCloudStandaloneWebMountForwardsOnceAndKeepsIDECanonical(t *testing.T) {
	calls := 0
	api := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.Path == "/api/v1/ide/deployments" {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		body, err := io.ReadAll(r.Body)
		if err != nil || r.Method != "PUT" || r.URL.RequestURI() != "/api/v1/objects/a/content?version=4" ||
			r.Header.Get("Authorization") != "Bearer PUBLIC" || string(body) != "PUBLIC bytes" {
			t.Fatal("Web request changed during routing")
		}
		w.WriteHeader(http.StatusNoContent)
	})
	h := cloudHTTPMux(api, t.TempDir(), t.TempDir())
	r := httptest.NewRequest("PUT", "/cloud/api/v1/objects/a/content?version=4", strings.NewReader("PUBLIC bytes"))
	r.Header.Set("Authorization", "Bearer PUBLIC")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 204 || calls != 1 {
		t.Fatalf("PUT status=%d calls=%d", w.Code, calls)
	}
	for _, path := range []string{"/cloud/api/v1/ide/deployments", "/cloud/api/v1/%69de/deployments", "/cloud/api/v1/ide"} {
		w = httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("POST", path, nil))
		if w.Code != 404 || calls != 1 {
			t.Fatalf("unexpected IDE alias %s status=%d calls=%d", path, w.Code, calls)
		}
	}
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("POST", "/api/v1/ide/deployments", nil))
	if w.Code != 202 || calls != 2 {
		t.Fatalf("canonical IDE status=%d calls=%d", w.Code, calls)
	}
}

func TestCloudLocalPreviewOrigin(t *testing.T) {
	const address = "127.0.0.1:41414"
	handler := localPreviewOrigin(address, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) }))
	for _, c := range []struct {
		host, origin, site string
		want               int
	}{
		{address, "", "none", 204},
		{address, "http://" + address, "same-origin", 204},
		{"outside.test:41414", "", "none", 403},
		{address, "http://127.0.0.1:42424", "same-site", 403},
		{address, "null", "", 403},
		{address, "", "cross-site", 403},
	} {
		req := httptest.NewRequest("GET", "http://"+c.host+"/cloud/", nil)
		if c.origin != "" {
			req.Header.Set("Origin", c.origin)
		}
		req.Header.Set("Sec-Fetch-Site", c.site)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != c.want {
			t.Errorf("host %s origin %s site %s: got %d want %d", c.host, c.origin, c.site, w.Code, c.want)
		}
	}
}
