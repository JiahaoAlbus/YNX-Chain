package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/contribution"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
)

// A NEW signed PUBLIC task reaches its durable preparing record; normal Stop
// cancels it. Read the same stopped/cold record through the real native service
// and original kernel UDS list/get handler. No raw journal edits or fake effects.
func TestNetworkResourceHistoryFailureStoppedKernelProjection(t *testing.T) {
	root, err := os.MkdirTemp("/tmp", "p09hf-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	root, err = filepath.EvalSymlinks(root)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "resource.json")
	ip, ik, _ := ed25519.GenerateKey(rand.Reader)
	pp, pk, _ := ed25519.GenerateKey(rand.Reader)
	runner, err := contribution.NewControlledSandbox(path, resourceHistoryPublicAuthority{ip, pp})
	if err != nil {
		t.Fatal(err)
	}
	input := bytes.Repeat([]byte("PUBLIC local history bytes."), 8192)
	w := contribution.Work{Job: "PUBLIC-history-stop-cold", Kind: "verify_chunk", Issuer: "PUBLIC-issuer", Input: contribution.Bind(input), Limits: contribution.Limits{CPUMilli: "1", MemoryBytes: "25165824", StorageBytes: "0", EgressBytes: "0", DurationMillis: "5000"}, ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}
	c := contribution.Consent{Principal: "PRIVATE-principal", Job: w.Job, Manifest: contribution.Bind(contribution.ManifestPayload(w)), Limits: w.Limits, ExpiresAt: w.ExpiresAt, Nonce: "PRIVATE-once-nonce", Allow: true}
	done := make(chan error, 1)
	go func() {
		_, e := runner.StartContribution(context.Background(), w, c, ed25519.Sign(ik, contribution.ManifestPayload(w)), ed25519.Sign(pk, contribution.ConsentPayload(c)), input)
		done <- e
	}()
	defer runner.Close()
	until := time.Now().Add(3 * time.Second)
	for {
		if record, found := runner.Record(w.Job); found && record.State == "preparing" {
			break
		}
		select {
		case e := <-done:
			t.Fatal("no actual claimed job", e)
		default:
		}
		if time.Now().After(until) {
			t.Fatal("job not admitted")
		}
		time.Sleep(time.Millisecond)
	}
	if err = runner.StopContribution(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err = <-done; !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	live, found, err := runner.GetHistory(context.Background(), w.Job)
	if err != nil || !found || live.State != "stopped" || live.FailureCode == nil || *live.FailureCode != "CANCELLED" {
		t.Fatal(live, err)
	}
	if err = runner.Close(); err != nil {
		t.Fatal(err)
	}
	cold, err := contribution.NewDisabled(path)
	if err != nil {
		t.Fatal(err)
	}
	defer cold.Close()
	directory := filepath.Join(root, "ipc")
	server, err := startNativeService(context.Background(), directory, nil, nil, cold)
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close(context.Background())
	before, _ := os.ReadFile(path)
	read := func(op, payload string) map[string]any {
		t.Helper()
		reply, err := localipc.Call(context.Background(), directory, localipc.Request{Version: localipc.Version, ID: "history_failure", Operation: op, Payload: json.RawMessage(payload)})
		if err != nil || reply.Result == nil || !reply.Peer.NativeIPCVerified || reply.Peer.BrowserIdentityVerified {
			t.Fatal("normal kernel caller", reply, err)
		}
		raw := reply.Result.Payload
		if len(raw) > contribution.MaxResourceHistoryWireBytes {
			t.Fatal("wire budget")
		}
		var value map[string]any
		if json.Unmarshal(raw, &value) != nil {
			t.Fatal("invalid projection")
		}
		if value["code"] != "OK" || value["historical"] != true || value["authority"] != false || value["productionEnabled"] != false || value["rewards"] != "NOT_AUTHORIZED" {
			t.Fatal("history invented authorization", value)
		}
		for _, secret := range []string{"PRIVATE", "consentNonce", "firstCause", "cleanupFailure", "authorizedJobs", "failure\""} {
			if bytes.Contains(raw, []byte(secret)) {
				t.Fatal("private raw cause/authority exported", secret, string(raw))
			}
		}
		caps := value["capabilities"].(map[string]any)
		// Existing read/meter and negative Stop controls are not production
		// dispatch. Explicit Stop may turn that same negative control off.
		expectedCaps := map[string]any{"read": true, "meter": true, "stop": cold.VerifyResourceMeter().State != "stopped", "review": false, "cancelReview": false, "productionDispatch": false}
		if !reflect.DeepEqual(caps, expectedCaps) {
			t.Fatal("history changed original capabilities", caps)
		}
		if out := os.Getenv("YNX_NETWORK_HISTORY_FAILURE_EVIDENCE_DIR"); out != "" {
			if err = os.WriteFile(filepath.Join(out, "PUBLIC_KERNEL_"+op+".json"), raw, 0600); err != nil {
				t.Fatal(err)
			}
		}
		return value
	}
	page := read("resource_list", `{"limit":50}`)
	rows := page["entries"].([]any)
	if len(rows) != 1 {
		t.Fatal(page)
	}
	row := rows[0].(map[string]any)
	detail := read("resource_get", `{"id":"PUBLIC-history-stop-cold"}`)["entry"].(map[string]any)
	if row["failureCode"] != "CANCELLED" || row["state"] != "stopped" || detail["failureCode"] != "CANCELLED" || detail["failureRecorded"] != true || detail["receipt"] != nil || detail["result"] != nil || detail["createdAt"] != nil || detail["updatedAt"] != nil {
		t.Fatal(row, detail)
	}
	if err = cold.StopContribution(context.Background()); err != nil {
		t.Fatal(err)
	}
	second := read("resource_get", `{"id":"PUBLIC-history-stop-cold"}`)["entry"].(map[string]any)
	after, _ := os.ReadFile(path)
	if !reflect.DeepEqual(detail, second) || !bytes.Equal(before, after) || cold.VerifyResourceMeter().VerifiedJobs != 0 || cold.VerifyResourceMeter().ActiveWorkers != 0 {
		t.Fatal("read/stop replayed or changed original stopped failure")
	}
	t.Log("PUBLIC controlled signatures -> original durable Stop/CANCELLED -> cold NewDisabled -> normal kernel resource_list/get; no source/reward authority, no journal mutation or replay")
}
