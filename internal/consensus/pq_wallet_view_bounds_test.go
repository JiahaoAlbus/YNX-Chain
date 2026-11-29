package consensus

import (
	"encoding/json"
	"runtime"
	"strings"
	"testing"
)

// A configured RPC can supply a syntactically valid bounded response containing
// far too many tiny records. Rejection must not first materialize all of them.
func TestPQWalletAccountViewOversizedPolicyAllocation(t *testing.T) {
	for name, suffix := range map[string]string{"over_limit": `{ }]}}`, "malformed_tail": `{"owner":1}]}}`} {
		t.Run(name, func(t *testing.T) {
			raw := []byte(`{"policy":{"records":[` + strings.Repeat(`{},`, 32767) + suffix)
			runtime.GC()
			var before, after runtime.MemStats
			runtime.ReadMemStats(&before)
			var view PQWalletAccountView
			err := json.Unmarshal(raw, &view)
			runtime.ReadMemStats(&after)
			if err == nil {
				t.Fatal("oversized policy was accepted")
			}
			if name == "over_limit" && err.Error() != "invalid PQ Wallet policy JSON shape" {
				t.Fatalf("expected original policy shape rejection, got %v", err)
			}
			allocated := after.TotalAlloc - before.TotalAlloc
			t.Logf("input=%d bytes allocated=%d bytes", len(raw), allocated)
			if allocated > 4<<20 {
				t.Fatalf("oversized policy parsing allocated %d bytes; maximum 4 MiB", allocated)
			}
			_, originalErr := originalPQWalletAccountView(raw)
			if !sameWalletViewError(originalErr, err) {
				t.Fatalf("original error=%#v candidate=%#v", originalErr, err)
			}
		})
	}
}
