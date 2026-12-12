package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/participation"
)

func TestParticipationPrepareSourceStatusHasNoFakeEntry(t *testing.T) {
	for _, tc := range []struct {
		status int
		code   string
	}{{405, "SOURCE_METHOD_NOT_ALLOWED"}, {404, "UNSUPPORTED"}, {501, "UNSUPPORTED"}, {403, "UNAVAILABLE"}} {
		t.Run(http.StatusText(tc.status), func(t *testing.T) {
			source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodGet || r.URL.Path != "/node/pq-identity" {
					t.Errorf("unexpected source request: %s %s", r.Method, r.URL.Path)
				}
				w.WriteHeader(tc.status)
			}))
			defer source.Close()
			network := participation.Network{Genesis: strings.Repeat("a", 64), NetworkID32: strings.Repeat("b", 64), NativeChainID: "6423", CometChainID: "independent-test-comet"}
			reader, err := participation.NewHTTPReader(source.URL, source.URL, network, source.Client())
			if err != nil {
				t.Fatal(err)
			}
			dir, err := filepath.EvalSymlinks(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			service, err := participation.New(filepath.Join(dir, "participation.json"), reader, nil)
			if err != nil {
				t.Fatal(err)
			}
			defer service.Close()
			req := participation.Request{RequestID: "entry-405", Owner: "0x" + strings.Repeat("4", 40), Action: participation.Delegate, Validator: "fixture-validator", AmountYNXT: "1", FeeCapYNXT: "1", ExpiresAt: time.Now().Add(5 * time.Minute).UTC().Format(time.RFC3339Nano)}
			body, _ := json.Marshal(req)
			result, err := nativeParticipation(context.Background(), service, localipc.Request{Operation: "participation_prepare", Payload: body})
			if err != nil {
				t.Fatal(err)
			}
			var got map[string]any
			if err = json.Unmarshal(result.Payload, &got); err != nil {
				t.Fatal(err)
			}
			if got["code"] != tc.code || got["entry"] != nil || got["authority"] != false || got["walletApproval"] != false {
				t.Fatalf("incorrect response %s", result.Payload)
			}
			if got["capabilities"].(map[string]any)["submit"] != false {
				t.Fatalf("unexpected submit capability %s", result.Payload)
			}
		})
	}
}

func TestParticipationSourceStatusPreservesOriginalUnknown(t *testing.T) {
	service, reader, wallet, _ := capabilitiesService(t, true)
	original := capabilitiesPrepare(t, service, 91)
	unknown, err := service.Submit(context.Background(), original.ID)
	if !errors.Is(err, participation.ErrUnknown) || unknown.ID != original.ID || unknown.State != participation.Unknown {
		t.Fatalf("original UNKNOWN not retained: %+v %v", unknown, err)
	}
	calls, publishes, lookups := reader.calls.Load(), wallet.publishes.Load(), wallet.lookups.Load()
	body, _ := json.Marshal(map[string]string{"id": original.ID})
	result, err := nativeParticipation(context.Background(), service, localipc.Request{Operation: "participation_get", Payload: body})
	if err != nil {
		t.Fatal(err)
	}
	var got struct {
		Code           string               `json:"code"`
		Entry          *participation.Entry `json:"entry"`
		Authority      bool                 `json:"authority"`
		WalletApproval bool                 `json:"walletApproval"`
	}
	if err = json.Unmarshal(result.Payload, &got); err != nil {
		t.Fatal(err)
	}
	if got.Code != "OK" || got.Entry == nil || got.Entry.ID != original.ID || got.Entry.State != participation.Unknown || got.Authority || got.WalletApproval {
		t.Fatalf("original UNKNOWN lost: %s", result.Payload)
	}
	if reader.calls.Load() != calls || wallet.publishes.Load() != publishes || wallet.lookups.Load() != lookups {
		t.Fatal("observation repeated a source or wallet operation")
	}
}
