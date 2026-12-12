package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

// A source status is diagnostic only and must not be confused with proof.
func TestReadonlyRPCReportsOriginalHTTPStatus(t *testing.T) {
	for _, code := range []int{http.StatusMethodNotAllowed, http.StatusServiceUnavailable, http.StatusOK} {
		t.Run(http.StatusText(code), func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(code)
				_, _ = w.Write([]byte(`{"source":"fixture"}`))
			}))
			defer upstream.Close()
			h := &helper{rpc: upstream.URL, client: upstream.Client()}
			report := h.readReport(context.Background(), "/proof", 1024)
			if code == http.StatusOK {
				if report.Status != "reported" || report.UpstreamHTTPStatus != 0 {
					t.Fatalf("unexpected success: %+v", report)
				}
			} else if report.Status != "unavailable" || report.Code != "RPC_HTTP_ERROR" || report.UpstreamHTTPStatus != code || report.Source != upstream.URL+"/proof" {
				t.Fatalf("lost original status or source: %+v", report)
			}
		})
	}
}
