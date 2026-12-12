package cloud

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"testing"
)

func TestP04IDEProjectRuntimeBodyLimitExcludesHTTPHeaders(t *testing.T) {
	m := publicIDEOCIFixture(t)
	ctx := context.Background()
	if _, err := m.e.ApplyExisting(ctx, m.p, bytes.NewReader(m.body), func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	op := m.operation()
	m.e.cfg.RuntimeOrigin = "https://public-runtime.separate.test"
	m.e.cfg.HTTPPort = 18081
	for _, size := range []int{MaxUploadBytes, MaxUploadBytes + 1} {
		t.Run(fmt.Sprint(size), func(t *testing.T) {
			body := bytes.Repeat([]byte("x"), size)
			m.e.input = func(context.Context, []byte, ...string) ([]byte, error) {
				return append([]byte(fmt.Sprintf("HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n", size)), body...), nil
			}
			response, err := m.e.RoundTripProject(ctx, op, &http.Request{Method: "GET", URL: &url.URL{Path: "/"}, Header: make(http.Header)})
			if size > MaxUploadBytes {
				if response != nil {
					response.Body.Close()
				}
				if err == nil {
					t.Fatal("oversized runtime body accepted")
				}
				return
			}
			if err != nil {
				t.Fatal("bounded body refused because of its HTTP headers", err)
			}
			got, err := io.ReadAll(response.Body)
			response.Body.Close()
			if err != nil || !bytes.Equal(got, body) {
				t.Fatal("bounded response changed", err)
			}
		})
	}
	for name, raw := range map[string][]byte{
		"truncated":      []byte("HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nabc"),
		"missing-header": []byte("HTTP/1.1 200 OK"),
		"large-header":   append([]byte("HTTP/1.1 200 OK\r\nX-Test: "), append(bytes.Repeat([]byte("x"), ideRuntimeHTTPHeaderLimit), []byte("\r\n\r\n")...)...),
	} {
		t.Run(name, func(t *testing.T) {
			m.e.input = func(context.Context, []byte, ...string) ([]byte, error) { return raw, nil }
			response, err := m.e.RoundTripProject(ctx, op, &http.Request{Method: "GET", URL: &url.URL{Path: "/"}, Header: make(http.Header)})
			if response != nil {
				response.Body.Close()
			}
			if err == nil {
				t.Fatal("invalid runtime response accepted")
			}
		})
	}
	if m.creates != 1 || m.starts != 1 {
		t.Fatal("runtime observation replayed original")
	}
}
