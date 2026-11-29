package explorer

import (
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestIndexerPageErrorStrictPropagation(t *testing.T) {
	for _, row := range []struct {
		name                    string
		status                  int
		contentType, body, code string
	}{
		{"warming", 503, "application/json", `{"code":"snapshot_warming","message":"private"}`, "snapshot_warming"},
		{"cursor", 400, "application/json", `{"code":"invalid_cursor","message":"private"}`, "invalid_cursor"},
		{"legacy", 400, "application/json; charset=utf-8", `{"code":"legacy_cursor_expired","message":"private"}`, "legacy_cursor_expired"},
		{"wrong-status", 503, "application/json", `{"code":"invalid_cursor","message":"private"}`, ""},
		{"duplicate", 400, "application/json", `{"code":"invalid_cursor","code":"invalid_cursor","message":"private"}`, ""},
		{"null", 400, "application/json", `{"code":"invalid_cursor","message":null}`, ""},
		{"unknown-key", 400, "application/json", `{"code":"invalid_cursor","message":"private","extra":1}`, ""},
		{"trailing", 400, "application/json", `{"code":"invalid_cursor","message":"private"}{}`, ""},
		{"wrong-type", 400, "text/plain", `{"code":"invalid_cursor","message":"private"}`, ""},
		{"oversize", 400, "application/json", `{"code":"invalid_cursor","message":"` + strings.Repeat("x", 4096) + `"}`, ""},
	} {
		t.Run(row.name, func(t *testing.T) {
			resp := &http.Response{StatusCode: row.status, Header: http.Header{"Content-Type": []string{row.contentType}}, Body: io.NopCloser(strings.NewReader(row.body))}
			got := readIndexerPageError(resp)
			if row.code == "" {
				if got != nil {
					t.Fatalf("accepted %+v", got)
				}
				return
			}
			if got == nil || got.code != row.code || got.status != row.status {
				t.Fatalf("got %+v", got)
			}
		})
	}
}
