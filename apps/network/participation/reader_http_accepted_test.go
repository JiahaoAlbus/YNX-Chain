package participation

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHTTPReaderAcceptedOnlyBoundUnknownAction(t *testing.T) {
	hash := "0x" + strings.Repeat("a", 64)
	for _, tc := range []struct {
		name, path, body string
		allowed          bool
	}{
		{"identity-pending", "/node/pq-identity", `{}`, false},
		{"staking-pending", "/staking/summary", `{}`, false},
		{"unknown-original", "/transactions/pq/actions/originals/" + hash, `{"status":"unknown","committed":false,"source":"comet-rpc","nativeTransactionHash":"` + hash + `"}`, true},
		{"claimed-committed", "/transactions/pq/actions/originals/" + hash, `{"status":"committed","committed":true,"source":"comet-rpc","nativeTransactionHash":"` + hash + `"}`, false},
		{"wrong-original", "/transactions/pq/actions/originals/" + hash, `{"status":"unknown","committed":false,"source":"comet-rpc","nativeTransactionHash":"0x` + strings.Repeat("b", 64) + `"}`, false},
		{"missing-committed", "/transactions/pq/actions/originals/" + hash, `{"status":"unknown","source":"comet-rpc","nativeTransactionHash":"` + hash + `"}`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(http.StatusAccepted)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer server.Close()
			r := &HTTPReader{client: server.Client()}
			var out json.RawMessage
			_, err := r.get(context.Background(), server.URL, tc.path, &out)
			if tc.allowed && err != nil || !tc.allowed && !errors.Is(err, ErrUnavailable) {
				t.Fatalf("err=%v, allowed=%v", err, tc.allowed)
			}
		})
	}
}
