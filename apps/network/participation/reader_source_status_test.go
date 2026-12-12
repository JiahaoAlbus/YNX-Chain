package participation

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestReaderSourceMethodStatusPreservesUnsupported(t *testing.T) {
	for _, status := range []int{http.StatusMethodNotAllowed, http.StatusNotFound, http.StatusNotImplemented, http.StatusForbidden} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet {
					t.Error("unexpected method")
				}
				w.WriteHeader(status)
			}))
			defer server.Close()
			reader := &HTTPReader{client: server.Client()}
			var out json.RawMessage
			_, err := reader.get(context.Background(), server.URL, "/staking/summary", &out)
			if errors.Is(err, ErrSourceMethodNotAllowed) != (status == http.StatusMethodNotAllowed) {
				t.Fatalf("source method: status=%d err=%v", status, err)
			}
			if errors.Is(err, ErrUnsupported) != (status != http.StatusForbidden) {
				t.Fatalf("unsupported: status=%d err=%v", status, err)
			}
			if status == http.StatusForbidden && !errors.Is(err, ErrUnavailable) {
				t.Fatalf("access failure: %v", err)
			}
		})
	}
}
