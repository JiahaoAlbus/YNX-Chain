package localipc

import (
	"encoding/json"
	"testing"
	"time"
)

func TestOriginalStopProtocolHasBoundedTypedEnvelope(t *testing.T) {
	for _, operation := range []string{"node_stop_original_v2", "node_stop_original_get_v2", "node_stop_original_bound_get_v3"} {
		r := Request{Version: Version, ID: "n_00000000000000000000000000000001", Operation: operation, Payload: json.RawMessage(`{}`)}
		if err := validateRequest(r); err != nil {
			t.Fatal(err)
		}
		r.Payload = json.RawMessage(`[]`)
		if err := validateRequest(r); err == nil {
			t.Fatal("array envelope accepted")
		}
		r.Payload = nil
		if err := validateRequest(r); err == nil {
			t.Fatal("missing envelope accepted")
		}
	}
	for _, operation := range []string{"node_stop_original_v2", "node_stop_original_get_v2", "node_stop_original_bound_get_v3"} {
		result := Result{Payload: json.RawMessage(`{"code":"UNSUPPORTED","productionGrant":false}`)}
		if err := validateResult(operation, result); err != nil {
			t.Fatalf("%s valid typed response rejected: %v", operation, err)
		}
		if err := validateResult(operation, Result{Payload: json.RawMessage(`null`)}); err == nil {
			t.Fatalf("%s null result accepted", operation)
		}
	}
	if OperationTimeout("node_stop_original_v2") != 65*time.Second {
		t.Fatal("native review budget lost")
	}
}
