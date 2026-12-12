package cloud

import (
	"strings"
	"testing"
)

func TestP04FileSessionV2DecisionScopeRemainsUnavailable(t *testing.T) {
	// Route and protocol selection only: no V2 owner or successful proof is made.
	for _, route := range []string{"GET /api/v1/access-decision-operations/{request}", "PUT /api/v1/access-decision-operations/{request}", "GET /api/v1/grant-revoke-operations/{request}", "PUT /api/v1/grant-revoke-operations/{request}"} {
		if got := originalCloudFileV2Scopes(route); len(got) != 0 {
			t.Fatalf("unregistered approval route gained scope: %s %v", route, got)
		}
	}
	has := func(value, part string) bool {
		for _, v := range strings.Fields(value) {
			if v == part {
				return true
			}
		}
		return false
	}
	for _, feature := range []string{"access-decision-once-v1", "access-once-v1", "grant-once-v1", "grant-revoke-once-v1", "link-custody-v1"} {
		if has(cloudObjectProtocols(true), feature) {
			t.Fatalf("unsupported V2 feature advertised: %s", feature)
		}
		if !has(cloudObjectProtocols(false), feature) {
			t.Fatalf("legacy feature lost: %s", feature)
		}
	}
	for _, feature := range []string{"create-once-v1", "version-once-v1", "list-snapshot-v1"} {
		if !has(cloudObjectProtocols(true), feature) {
			t.Fatalf("existing V2 file feature lost: %s", feature)
		}
	}
}
