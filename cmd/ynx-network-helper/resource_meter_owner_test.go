package main

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/contribution"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
)

func TestResourceMeterNormalOwnerLifetime(t *testing.T) {
	for _, loss := range []string{"closed", "lock_moved"} {
		t.Run(loss, func(t *testing.T) {
			root, err := os.MkdirTemp("/tmp", "p09-meter-")
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.RemoveAll(root) })
			root, err = filepath.EvalSymlinks(root)
			if err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(root, "resource.json")
			runner, err := contribution.NewDisabled(path)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = runner.Close() })
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			dir := filepath.Join(root, "ipc")
			server, err := startNativeService(ctx, dir, nil, nil, runner)
			if err != nil {
				t.Fatal(err)
			}
			defer server.Close(context.Background())
			type response struct {
				Code              string                `json:"code"`
				Meter             *contribution.Meter   `json:"meter"`
				Capabilities      resourceCapabilitySet `json:"capabilities"`
				ProductionEnabled bool                  `json:"productionEnabled"`
			}
			read := func(op string) (response, *localipc.Status) {
				t.Helper()
				request := localipc.Request{Version: localipc.Version, ID: op, Operation: op}
				if op != "status" {
					request.Payload = json.RawMessage(`{}`)
				}
				got, err := localipc.Call(ctx, dir, request)
				if err != nil || !got.Peer.NativeIPCVerified || got.Result == nil {
					t.Fatalf("%s kernel read: %+v %v", op, got, err)
				}
				var value response
				if op != "status" {
					if err := json.Unmarshal(got.Result.Payload, &value); err != nil {
						t.Fatalf("%s response: %v", op, err)
					}
				}
				return value, got.Result.Status
			}
			live, _ := read("resource_meter")
			if live.Code != "OK" || live.Meter == nil || live.Meter.Rewards != "NOT_AUTHORIZED" || !live.Capabilities.Meter || !live.Capabilities.Read || live.ProductionEnabled {
				t.Fatalf("live read: %+v", live)
			}
			_, liveStatus := read("status")
			if liveStatus == nil || liveStatus.Activity == nil || liveStatus.Activity.Resource.Code != "DISABLED" {
				t.Fatalf("live activity: %+v", liveStatus)
			}
			if loss == "closed" {
				if err := runner.Close(); err != nil {
					t.Fatal(err)
				}
			} else if err := os.Rename(path+".owner.lock", path+".owner.lock.held"); err != nil {
				t.Fatal(err)
			}
			for _, operation := range []string{"resource_status", "resource_meter"} {
				got, _ := read(operation)
				if got.Code != "UNAVAILABLE" || got.Meter != nil || got.Capabilities.Read || got.Capabilities.Meter || got.ProductionEnabled {
					t.Errorf("%s published stale measurements: %+v", operation, got)
				}
			}
			_, status := read("status")
			if status == nil || status.ResourceContribution != "unavailable" || status.Activity == nil || status.Activity.Resource.Code != "UNAVAILABLE" || status.Activity.Resource.State != "" || status.Activity.Resource.VerifiedJobs != "" || status.Activity.Resource.Rewards != "NOT_AUTHORIZED" {
				t.Errorf("helper activity published stale measurements: %+v", status)
			}
			if loss == "lock_moved" {
				stopped, _ := read("resource_stop")
				if stopped.Code != "OK" || stopped.Meter != nil || stopped.Capabilities.Stop || stopped.ProductionEnabled {
					t.Errorf("local stop did not seal without publishing stale meter: %+v", stopped)
				}
			}
		})
	}
}
