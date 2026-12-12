package main

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/ownednode"
)

type originalStopGatePrompt struct{ called int }

func (p *originalStopGatePrompt) Confirm(context.Context, ownednode.Intent, string) error {
	p.called++
	return nil
}

func TestOriginalStopIPCUnavailableBeforePrompt(t *testing.T) {
	prompt := &originalStopGatePrompt{}
	for _, op := range []string{"node_stop_original_v2", "node_stop_original_get_v2", "node_stop_original_bound_get_v3"} {
		req := localipc.Request{Version: localipc.Version, ID: "PUBLIC-original", Operation: op, Payload: json.RawMessage(`{}`)}
		result, err := nativeNode(context.Background(), nil, localipc.Peer{}, req, prompt)
		if err != nil {
			t.Fatal(err)
		}
		var value struct {
			Code string `json:"code"`
		}
		if err = json.Unmarshal(result.Payload, &value); err != nil || value.Code != "UNSUPPORTED" {
			t.Fatalf("%s %s %v", op, value.Code, err)
		}
		if prompt.called != 0 {
			t.Fatal("unqualified original stop prompted")
		}
	}
}
