package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"runtime"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/participation"
)

// PUBLIC control only: fixture Wallet returns a dropped response without keys,
// signatures or network effects. It creates a genuine UNKNOWN journal record.
func TestParticipationReadNormalClosedOwnerDoesNotReturnOldEntry(t *testing.T) {
	service, reader, wallet, _ := capabilitiesService(t, true)
	original := capabilitiesPrepare(t, service, 1)
	unknown, err := service.Submit(context.Background(), original.ID)
	if !errors.Is(err, participation.ErrUnknown) || unknown.State != participation.Unknown {
		t.Fatal("no original UNKNOWN", unknown, err)
	}
	calls, publishes, lookups := reader.calls.Load(), wallet.publishes.Load(), wallet.lookups.Load()
	root, err := os.MkdirTemp("/tmp", "p09pr-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	root, err = filepath.EvalSymlinks(root)
	if err != nil {
		t.Fatal(err)
	}
	server, err := startNativeService(context.Background(), filepath.Join(root, "ipc"), service, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close(context.Background())
	if err = service.Close(); err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(map[string]string{"id": original.ID})
	response, err := localipc.Call(context.Background(), filepath.Join(root, "ipc"), localipc.Request{Version: localipc.Version, ID: "read_original", Operation: "participation_get", Payload: raw})
	if err != nil || response.Result == nil || !response.Peer.NativeIPCVerified {
		t.Fatal("actual kernel get", response, err)
	}
	if out := os.Getenv("YNX_NETWORK_PARTICIPATION_READ_EVIDENCE_DIR"); out != "" {
		if err = os.WriteFile(filepath.Join(out, "PUBLIC_CLOSED_OWNER_GET.json"), response.Result.Payload, 0600); err != nil {
			t.Fatal(err)
		}
	}
	var dto map[string]any
	_ = json.Unmarshal(response.Result.Payload, &dto)
	if dto["code"] != "UNAVAILABLE" || dto["entry"] != nil {
		t.Fatalf("lost owner falsely returned original record as successful live read: %s", response.Result.Payload)
	}
	if dto["authority"] != false || dto["walletApproval"] != false {
		t.Fatal("read created authority", dto)
	}
	for _, v := range dto["capabilities"].(map[string]any) {
		if v != false {
			t.Fatal("lost owner retained capabilities", dto)
		}
	}
	if reader.calls.Load() != calls || wallet.publishes.Load() != publishes || wallet.lookups.Load() != lookups {
		t.Fatal("read replayed original Wallet/RPC")
	}
	retained, ok := service.Get(original.ID) // compatibility-only diagnostic snapshot
	if !ok || retained.State != participation.Unknown || retained.ID != unknown.ID || retained.PublishAttemptedAt != unknown.PublishAttemptedAt {
		t.Fatal("failure erased UNKNOWN", retained)
	}
}

func participationReadDTO(t *testing.T, ctx context.Context, s *participation.Service, id string) map[string]any {
	t.Helper()
	raw, _ := json.Marshal(map[string]string{"id": id})
	result, err := nativeParticipation(ctx, s, localipc.Request{Operation: "participation_get", Payload: raw})
	if err != nil {
		t.Fatal(err)
	}
	var out map[string]any
	if json.Unmarshal(result.Payload, &out) != nil {
		t.Fatal("bad normal DTO")
	}
	return out
}

func TestParticipationReadNormalContextMissingAndColdUnknown(t *testing.T) {
	service, reader, wallet, path := capabilitiesService(t, true)
	entry := capabilitiesPrepare(t, service, 2)
	original, err := service.Submit(context.Background(), entry.ID)
	if !errors.Is(err, participation.ErrUnknown) {
		t.Fatal(err)
	}
	rc, pub, look := reader.calls.Load(), wallet.publishes.Load(), wallet.lookups.Load()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	dto := participationReadDTO(t, ctx, service, entry.ID)
	if dto["code"] != "CANCELLED" || dto["entry"] != nil {
		t.Fatal("cancelled get falsely OK", dto)
	}
	for _, tc := range []struct{ id, code string }{{"PUBLIC-missing", "NOT_FOUND"}, {"/private/path", "INVALID"}} {
		value := participationReadDTO(t, context.Background(), service, tc.id)
		if value["code"] != tc.code || value["entry"] != nil {
			t.Fatal(value)
		}
	}
	if absent := participationReadDTO(t, context.Background(), nil, entry.ID); absent["code"] != "NOT_SUPPLIED" {
		t.Fatal(absent)
	}
	if err = service.Close(); err != nil {
		t.Fatal(err)
	}
	cold, err := participation.New(path, reader, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer cold.Close()
	root, err := os.MkdirTemp("/tmp", "p09pr-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	root, err = filepath.EvalSymlinks(root)
	if err != nil {
		t.Fatal(err)
	}
	server, err := startNativeService(context.Background(), filepath.Join(root, "ipc"), cold, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close(context.Background())
	before, _ := os.ReadFile(path)
	raw, _ := json.Marshal(map[string]string{"id": entry.ID})
	response, err := localipc.Call(context.Background(), filepath.Join(root, "ipc"), localipc.Request{Version: localipc.Version, ID: "read_cold", Operation: "participation_get", Payload: raw})
	if err != nil || response.Result == nil || !response.Peer.NativeIPCVerified || response.Peer.BrowserIdentityVerified {
		t.Fatal(response, err)
	}
	var result struct {
		Code                      string               `json:"code"`
		Entry                     *participation.Entry `json:"entry"`
		Authority, WalletApproval bool
		Capabilities              participationCapabilitySet
	}
	if json.Unmarshal(response.Result.Payload, &result) != nil || result.Code != "OK" || result.Entry == nil || !reflect.DeepEqual(*result.Entry, original) || result.Capabilities.Submit || !result.Capabilities.Read || result.Authority || result.WalletApproval {
		t.Fatal("cold read changed original or granted dispatch", string(response.Result.Payload))
	}
	after, _ := os.ReadFile(path)
	if !bytes.Equal(before, after) || reader.calls.Load() != rc || wallet.publishes.Load() != pub || wallet.lookups.Load() != look {
		t.Fatal("normal get replayed/queried/wrote original")
	}
	if out := os.Getenv("YNX_NETWORK_PARTICIPATION_READ_EVIDENCE_DIR"); out != "" {
		if err = os.WriteFile(filepath.Join(out, "PUBLIC_COLD_UNKNOWN_GET.json"), response.Result.Payload, 0600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestParticipationReadNormalOwnerLostDoesNotReturnOldEntry(t *testing.T) {
	service, reader, wallet, path := capabilitiesService(t, false)
	entry := capabilitiesPrepare(t, service, 3)
	rc, pub, look := reader.calls.Load(), wallet.publishes.Load(), wallet.lookups.Load()
	original := path + ".owner.lock"
	held := original + ".PUBLIC-held"
	if err := os.Rename(original, held); err != nil {
		t.Fatal(err)
	}
	// Restore only this test's same known file for ordinary fixture Close; never
	// create a replacement owner/Root or call a productive method after restore.
	t.Cleanup(func() {
		if err := os.Rename(held, original); err != nil {
			t.Error(err)
		}
	})
	before, _ := os.ReadFile(path)
	dto := participationReadDTO(t, context.Background(), service, entry.ID)
	if dto["code"] != "UNAVAILABLE" || dto["entry"] != nil {
		t.Fatal("owner loss looked successful", dto)
	}
	for _, value := range dto["capabilities"].(map[string]any) {
		if value != false {
			t.Fatal("lost owner kept capability", dto)
		}
	}
	after, _ := os.ReadFile(path)
	if !bytes.Equal(before, after) || reader.calls.Load() != rc || wallet.publishes.Load() != pub || wallet.lookups.Load() != look {
		t.Fatal("lost owner lookup caused effects")
	}
}

func TestParticipationReconcileNormalUnavailableOrCancelledHasNoEntry(t *testing.T) {
	for _, code := range []string{"UNAVAILABLE", "CANCELLED"} {
		t.Run(code, func(t *testing.T) {
			service, reader, wallet, path := capabilitiesService(t, true)
			prepared := capabilitiesPrepare(t, service, 1)
			original, err := service.Submit(context.Background(), prepared.ID)
			if !errors.Is(err, participation.ErrUnknown) || original.State != participation.Unknown {
				t.Fatal("no original UNKNOWN", original, err)
			}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			if code == "UNAVAILABLE" {
				if err := service.Close(); err != nil {
					t.Fatal(err)
				}
			} else {
				cancel()
			}
			before, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			reads, publishes, lookups := reader.calls.Load(), wallet.publishes.Load(), wallet.lookups.Load()
			raw, err := json.Marshal(map[string]string{"id": original.ID})
			if err != nil {
				t.Fatal(err)
			}
			result, err := nativeParticipation(ctx, service, localipc.Request{Operation: "participation_reconcile", Payload: raw})
			if err != nil {
				t.Fatal(err)
			}
			var dto struct {
				Code           string                     `json:"code"`
				Entry          json.RawMessage            `json:"entry"`
				Authority      bool                       `json:"authority"`
				WalletApproval bool                       `json:"walletApproval"`
				Capabilities   participationCapabilitySet `json:"capabilities"`
			}
			if err = json.Unmarshal(result.Payload, &dto); err != nil || dto.Code != code ||
				string(dto.Entry) != "null" || dto.Authority || dto.WalletApproval || dto.Capabilities.Submit {
				t.Fatalf("unexpected native reconcile result: %s %v", result.Payload, err)
			}
			after, err := os.ReadFile(path)
			retained, found := service.Get(original.ID)
			if err != nil || !bytes.Equal(before, after) || !found || !reflect.DeepEqual(retained, original) ||
				reader.calls.Load() != reads || wallet.publishes.Load() != publishes || wallet.lookups.Load() != lookups {
				t.Fatal("reconcile changed the original UNKNOWN or performed an adapter call", err)
			}
		})
	}
}

// Original cmd-only CI now includes the package-local lifecycle/persist-fault
// checks. No old Wallet/chain integration group is run by this new entry.
func TestParticipationReadModule(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, filepath.Join(runtime.GOROOT(), "bin/go"), "test", "-mod=readonly", "-p", "1", "-race", "-count=1", "-v", "./apps/network/participation", "-run", "^TestParticipationReadEntry")
	command.Dir = "../.."
	if raw, err := command.CombinedOutput(); err != nil {
		t.Fatalf("original local participation read: %v %s", err, raw)
	} else {
		t.Log(string(raw))
	}
}
