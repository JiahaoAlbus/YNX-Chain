package main

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/ownednode"
)

type nodeStatusSequence struct {
	calls  []string
	before ownednode.Status
	after  ownednode.Status
	err    error
}

func (r *nodeStatusSequence) RefreshSynchronization(context.Context, localipc.Peer) (ownednode.Synchronization, error) {
	r.calls = append(r.calls, "refresh")
	return ownednode.Synchronization{}, errors.New("synchronization observation unavailable")
}

func (r *nodeStatusSequence) Status(localipc.Peer) (ownednode.Status, error) {
	r.calls = append(r.calls, "status")
	if len(r.calls) == 2 {
		return r.before, r.err
	}
	return r.after, nil
}

type statusConsentProbe struct{ t *testing.T }

func (p *statusConsentProbe) Confirm(context.Context, ownednode.Intent, string) error {
	p.t.Fatal("status must not call native consent")
	return nil
}

func TestNativeNodeStatusSnapshot(t *testing.T) {
	var noProducer *statusConsentProbe
	producer := &statusConsentProbe{t: t}
	for _, tc := range []struct {
		name       string
		payload    string
		prompt     nodeConsent
		statusErr  error
		wantCode   string
		wantCaps   nodeCapabilitySet
		wantDecode bool
	}{
		{
			name:     "running snapshot survives refresh failure",
			payload:  "{}",
			prompt:   producer,
			wantCode: "OK",
			wantCaps: nodeCapabilitySet{Stop: true, VisibleConsent: true, Read: true},
		},
		{
			name:     "typed nil producer is absent",
			payload:  "{}",
			prompt:   noProducer,
			wantCode: "OK",
			wantCaps: nodeCapabilitySet{Read: true},
		},
		{
			name:      "failed snapshot stays unavailable",
			payload:   "{}",
			prompt:    producer,
			statusErr: errors.New("original status unavailable"),
			wantCode:  "UNAVAILABLE",
		},
		{
			name:       "invalid request does not read node",
			payload:    `{"allow":true}`,
			wantDecode: true,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reader := &nodeStatusSequence{
				before: ownednode.Status{NodeID: ownednode.NodeID, Mode: "production", Stage: "running", Generation: 7, ProcessOwned: true},
				after:  ownednode.Status{NodeID: ownednode.NodeID, Mode: "production", Stage: "stopped", Generation: 8},
				err:    tc.statusErr,
			}
			result, err := readNativeNodeStatus(context.Background(), reader, localipc.Peer{}, []byte(tc.payload), tc.prompt)
			if tc.wantDecode {
				if err == nil || len(reader.calls) != 0 {
					t.Fatalf("invalid payload reached status: calls %v, result %+v, err %v", reader.calls, result, err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(reader.calls, []string{"refresh", "status"}) {
				t.Fatalf("status did not reuse one snapshot: calls %v", reader.calls)
			}
			var value struct {
				Code            string            `json:"code"`
				Node            *ownednode.Status `json:"node"`
				ProductionGrant *bool             `json:"productionGrant"`
				Capabilities    nodeCapabilitySet `json:"capabilities"`
			}
			if err = json.Unmarshal(result.Payload, &value); err != nil {
				t.Fatal(err)
			}
			if value.Code != tc.wantCode || value.Capabilities != tc.wantCaps || value.ProductionGrant == nil || *value.ProductionGrant {
				t.Fatalf("status response crossed snapshot or authority boundary: %s", result.Payload)
			}
			if tc.statusErr != nil {
				if value.Node != nil {
					t.Fatalf("failed status leaked stale node: %s", result.Payload)
				}
			} else if value.Node == nil || value.Node.Stage != "running" || value.Node.Generation != 7 || !value.Node.ProcessOwned {
				t.Fatalf("response lost original snapshot: %s", result.Payload)
			}
		})
	}
}
