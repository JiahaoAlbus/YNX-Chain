package localipc

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestResourceHistoryExactReadProtocol(t *testing.T) {
	for _, tc := range []struct{ op, raw string }{{"resource_list", `{}`}, {"resource_list", `{"cursor":"opaque","limit":50}`}, {"resource_get", `{"id":"PUBLIC.object:1-_."}`}} {
		if err := validateRequest(Request{Version: Version, ID: "history", Operation: tc.op, Payload: json.RawMessage(tc.raw)}); err != nil {
			t.Fatal(tc, err)
		}
	}
	for _, tc := range []struct{ op, raw string }{
		{"resource_list", `null`}, {"resource_list", `{"limit":null}`}, {"resource_list", `{"limit":1.0}`}, {"resource_list", `{"limit":1e0}`}, {"resource_list", `{"limit":"1"}`}, {"resource_list", `{"limit":0}`}, {"resource_list", `{"limit":51}`}, {"resource_list", `{"limit":2,"limit":2}`}, {"resource_list", `{"path":"/private"}`}, {"resource_list", `{"cursor":"` + strings.Repeat("x", 513) + `"}`},
		{"resource_get", `{}`}, {"resource_get", `{"id":null}`}, {"resource_get", `{"id":"../private"}`}, {"resource_get", `{"id":"a","id":"a"}`}, {"resource_get", `{"id":"a","allow":true}`}, {"resource_get", `{"id":"` + strings.Repeat("x", 129) + `"}`}, {"resource_execute", `{}`},
	} {
		if _, err := DecodeResourceHistoryPayload(tc.op, json.RawMessage(tc.raw)); err == nil {
			t.Fatal("invalid read accepted", tc)
		}
	}
}
