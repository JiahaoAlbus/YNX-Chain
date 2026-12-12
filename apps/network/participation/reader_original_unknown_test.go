package participation

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestOriginalUnknownReadbackRequiresBoundExplicitState(t *testing.T) {
	hash := "0x" + strings.Repeat("a", 64)
	for _, tc := range []struct {
		name   string
		status int
		body   string
		want   error
	}{
		{"200-bound", 200, `{"status":"unknown","committed":false,"source":"comet-rpc","nativeTransactionHash":"` + hash + `"}`, nil},
		{"202-bound", 202, `{"status":"unknown","committed":false,"source":"comet-rpc","nativeTransactionHash":"` + hash + `"}`, nil},
		{"200-missing-committed", 200, `{"status":"unknown","source":"comet-rpc","nativeTransactionHash":"` + hash + `"}`, ErrInvalid},
		{"200-committed-true", 200, `{"status":"unknown","committed":true,"source":"comet-rpc","nativeTransactionHash":"` + hash + `"}`, ErrInvalid},
		{"200-wrong-source", 200, `{"status":"unknown","committed":false,"source":"other","nativeTransactionHash":"` + hash + `"}`, ErrInvalid},
		{"200-wrong-original", 200, `{"status":"unknown","committed":false,"source":"comet-rpc","nativeTransactionHash":"0x` + strings.Repeat("b", 64) + `"}`, ErrInvalid},
		{"202-missing-committed", 202, `{"status":"unknown","source":"comet-rpc","nativeTransactionHash":"` + hash + `"}`, ErrUnavailable},
		{"202-wrong-source", 202, `{"status":"unknown","committed":false,"source":"other","nativeTransactionHash":"` + hash + `"}`, ErrUnavailable},
		{"202-wrong-original", 202, `{"status":"unknown","committed":false,"source":"comet-rpc","nativeTransactionHash":"0x` + strings.Repeat("b", 64) + `"}`, ErrUnavailable},
		{"202-committed-true", 202, `{"status":"unknown","committed":true,"source":"comet-rpc","nativeTransactionHash":"` + hash + `"}`, ErrUnavailable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet || r.URL.Path != "/transactions/pq/actions/originals/"+hash {
					t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
				}
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer srv.Close()
			reader := &HTTPReader{chain: srv.URL, client: srv.Client()}
			got, err := reader.ReadResult(context.Background(), Intent{}, hash)
			if tc.want != nil {
				if !errors.Is(err, tc.want) || got != (Observation{}) {
					t.Fatalf("unbound response exposed: %+v %v", got, err)
				}
				return
			}
			if err != nil || got.Status != "unknown" || got.NativeHash != hash || got.Source != "comet-rpc" || got.IndependentFinality {
				t.Fatalf("valid unknown: %+v %v", got, err)
			}
		})
	}
}
