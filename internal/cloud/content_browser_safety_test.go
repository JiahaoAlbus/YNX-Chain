package cloud

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestP04OriginalFileAndShareContentBrowserSafety(t *testing.T) {
	s := p04Service(t)
	t.Cleanup(func() { _ = s.Close() })
	tests := []struct {
		name, mime, body string
		active           bool
	}{
		{"PUBLIC.html", "text/html", `<script src="/PUBLIC.js"></script>`, true},
		{"PUBLIC.svg", "image/svg+xml", `<svg xmlns="http://www.w3.org/2000/svg"><script>PUBLIC</script></svg>`, true},
		{"PUBLIC.unknown", "text/javascript", `PUBLIC_SCRIPT`, true},
		{"PUBLIC.txt", "text/plain", "PUBLIC plain content", false},
		{"PUBLIC.png", "image/png", "PUBLIC png bytes", false},
	}
	server := NewServer(s)
	for _, tc := range tests {
		t.Run(tc.mime, func(t *testing.T) {
			object, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFile, Name: tc.name, MIME: tc.mime, Content: []byte(tc.body)})
			if err != nil {
				t.Fatal(err)
			}
			_, token, err := s.CreateLink(p04Owner, object.ID, "viewer", time.Now().Add(time.Hour))
			if err != nil {
				t.Fatal(err)
			}
			for _, kind := range []string{"share", "session"} {
				request := httptest.NewRequest(http.MethodGet, "/api/v1/objects/"+object.ID+"/content", nil)
				request.SetPathValue("id", object.ID)
				response := httptest.NewRecorder()
				if kind == "session" {
					server.content(response, request, Session{Account: p04Owner, Product: "cloud", Scopes: []string{"files.read"}})
				} else {
					request = httptest.NewRequest(http.MethodGet, "/api/v1/shares/"+token+"/content", nil)
					SecureHandler(server.Handler()).ServeHTTP(response, request)
				}
				if response.Code != http.StatusOK || response.Body.String() != tc.body {
					t.Fatalf("%s body: %d %q", kind, response.Code, response.Body.String())
				}
				if response.Header().Get("X-Content-Type-Options") != "nosniff" || !strings.Contains(response.Header().Get("Content-Security-Policy"), "sandbox") {
					t.Fatalf("%s browser isolation missing: %#v", kind, response.Header())
				}
				if tc.active && (response.Header().Get("Content-Type") != "application/octet-stream" || !strings.HasPrefix(response.Header().Get("Content-Disposition"), "attachment")) {
					t.Fatalf("%s active content remains inline: %#v", kind, response.Header())
				}
				if !tc.active && (response.Header().Get("Content-Type") != tc.mime || !strings.HasPrefix(response.Header().Get("Content-Disposition"), "inline")) {
					t.Fatalf("%s ordinary preview changed: %#v", kind, response.Header())
				}
				if response.Header().Get("X-Object-Version") != "1" || response.Header().Get("X-Content-SHA256") != hashBytes([]byte(tc.body)) {
					t.Fatalf("%s original version binding missing", kind)
				}
				if kind == "share" && tc.active {
					rangeReq := httptest.NewRequest(http.MethodGet, "/api/v1/shares/"+token+"/content", nil)
					rangeReq.Header.Set("Range", "bytes=0-3")
					rangeResp := httptest.NewRecorder()
					SecureHandler(server.Handler()).ServeHTTP(rangeResp, rangeReq)
					if rangeResp.Code != http.StatusPartialContent || rangeResp.Body.String() != tc.body[:4] || rangeResp.Header().Get("Content-Type") != "application/octet-stream" || !strings.HasPrefix(rangeResp.Header().Get("Content-Disposition"), "attachment") || !strings.Contains(rangeResp.Header().Get("Content-Security-Policy"), "sandbox") {
						t.Fatalf("shared range response changed or executable: %d %#v", rangeResp.Code, rangeResp.Header())
					}
				}
			}
		})
	}
}
