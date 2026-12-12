package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/contribution"
	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
)

type resourceHistoryPublicAuthority struct{ issuer, person ed25519.PublicKey }

func (a resourceHistoryPublicAuthority) VerifyManifest(_ context.Context, _ string, p, s []byte) error {
	if !ed25519.Verify(a.issuer, p, s) {
		return contribution.ErrDenied
	}
	return nil
}
func (a resourceHistoryPublicAuthority) VerifyConsent(_ context.Context, _ string, p, s []byte) error {
	if !ed25519.Verify(a.person, p, s) {
		return contribution.ErrDenied
	}
	return nil
}
func createResourceHistoryPublicJournal(t *testing.T, path string) string {
	t.Helper()
	ip, ik, _ := ed25519.GenerateKey(rand.Reader)
	pp, pk, _ := ed25519.GenerateKey(rand.Reader)
	runner, err := contribution.NewControlledSandbox(path, resourceHistoryPublicAuthority{ip, pp})
	if err != nil {
		t.Fatal(err)
	}
	defer runner.Close()
	input := []byte("PUBLIC local contribution history only")
	w := contribution.Work{Job: "PUBLIC.history:original-1", Kind: "verify_chunk", Issuer: "PUBLIC-issuer", Input: contribution.Bind(input), Limits: contribution.Limits{CPUMilli: "1000", MemoryBytes: strconv.Itoa(len(input) + (64 << 10)), StorageBytes: "0", EgressBytes: "0", DurationMillis: "5000"}, ExpiresAt: time.Now().Add(time.Hour).UTC().Format(time.RFC3339Nano)}
	c := contribution.Consent{Principal: "PRIVATE-principal", Job: w.Job, Manifest: contribution.Bind(contribution.ManifestPayload(w)), Limits: w.Limits, ExpiresAt: w.ExpiresAt, Nonce: "PRIVATE-one-use-nonce", Allow: true}
	if _, err = runner.StartContribution(context.Background(), w, c, ed25519.Sign(ik, contribution.ManifestPayload(w)), ed25519.Sign(pk, contribution.ConsentPayload(c)), input); err != nil {
		t.Fatal("start original PUBLIC fixture", err)
	}
	if err = runner.Wait(context.Background()); err != nil {
		t.Fatal("wait original PUBLIC fixture", err)
	}
	record, _ := runner.Record(w.Job)
	if _, err = runner.VerifyWorkReceipt(context.Background(), w.Job, record.Result, input); err != nil {
		t.Fatal("verify original PUBLIC fixture", record.State, record.Failure, err)
	}
	return w.Job
}
func resourceHistoryPublicEvidence(t *testing.T, name string, value []byte) {
	t.Helper()
	if out := os.Getenv("YNX_NETWORK_HISTORY_EVIDENCE_DIR"); out != "" {
		if err := os.WriteFile(filepath.Join(out, name), value, 0600); err != nil {
			t.Fatal(err)
		}
	}
}
func TestNetworkResourceHistoryOriginalKernelColdReadonly(t *testing.T) {
	base := os.TempDir()
	if _, err := os.Stat("/Volumes/西部数据"); err == nil {
		base = "/Volumes/西部数据"
	}
	root, err := os.MkdirTemp(base, "p09rh-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(root)
	path := filepath.Join(root, "resource.json")
	id := createResourceHistoryPublicJournal(t, path)
	runner, err := contribution.NewDisabled(path)
	if err != nil {
		t.Fatal(err)
	}
	defer runner.Close()
	directory := filepath.Join(root, "ipc")
	server, err := startNativeService(context.Background(), directory, nil, nil, runner)
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close(context.Background())
	before, _ := os.ReadFile(path)
	read := func(operation string, payload string) map[string]any {
		t.Helper()
		response, err := localipc.Call(context.Background(), directory, localipc.Request{Version: localipc.Version, ID: "history_read", Operation: operation, Payload: json.RawMessage(payload)})
		if err != nil || response.Result == nil || !response.Peer.NativeIPCVerified || response.Peer.BrowserIdentityVerified {
			t.Fatal("original private kernel read", err)
		}
		if len(response.Result.Payload) > contribution.MaxResourceHistoryWireBytes {
			t.Fatal("wire history oversize")
		}
		var value map[string]any
		if json.Unmarshal(response.Result.Payload, &value) != nil {
			t.Fatal("bad public DTO")
		}
		if value["historical"] != true || value["authority"] != false || value["productionEnabled"] != false || value["rewards"] != "NOT_AUTHORIZED" {
			t.Fatal("history invented authority", value)
		}
		for _, private := range []string{"PRIVATE", "consentNonce", "manifestOriginal", "claimOriginal", "consentOriginal", "authorizedJobs"} {
			if bytes.Contains(response.Result.Payload, []byte(private)) {
				t.Fatal("private original exported", private)
			}
		}
		if operation == "resource_list" {
			resourceHistoryPublicEvidence(t, "PUBLIC_RESOURCE_LIST.json", response.Result.Payload)
		}
		if operation == "resource_get" && value["code"] == "OK" {
			resourceHistoryPublicEvidence(t, "PUBLIC_RESOURCE_GET.json", response.Result.Payload)
		}
		return value
	}
	page := read("resource_list", `{"limit":20}`)
	rows := page["entries"].([]any)
	if page["code"] != "OK" || len(rows) != 1 || rows[0].(map[string]any)["id"] != id || rows[0].(map[string]any)["state"] != "historical" {
		t.Fatal("original cold IDs/states lost", page)
	}
	detail := read("resource_get", `{"id":"`+id+`"}`)
	entry := detail["entry"].(map[string]any)
	if detail["code"] != "OK" || entry["createdAt"] != nil || entry["updatedAt"] != nil || entry["receipt"] == nil || entry["class"] != contribution.SandboxClass {
		t.Fatal(detail)
	}
	if missing := read("resource_get", `{"id":"unknown:original"}`); missing["code"] != "NOT_FOUND" || missing["entry"] != nil {
		t.Fatal(missing)
	}
	afterReads, _ := os.ReadFile(path)
	if !bytes.Equal(before, afterReads) {
		t.Fatal("history changed original durable journal")
	}
	if err = runner.StopContribution(context.Background()); err != nil {
		t.Fatal(err)
	}
	before, _ = os.ReadFile(path)
	if page = read("resource_list", `{}`); page["code"] != "OK" {
		t.Fatal("revocation hid original history", page)
	}
	after, _ := os.ReadFile(path)
	if !bytes.Equal(before, after) || runner.VerifyResourceMeter().ActiveWorkers != 0 || runner.VerifyResourceMeter().VerifiedJobs != 0 {
		t.Fatal("history replayed/rewrote cold source")
	}
	for _, operation := range []string{"resource_list", "resource_get"} {
		invalid := []string{`{"path":"/journal"}`, `{"id":"/private"}`, `{"cursor":null}`, `{"limit":"20"}`, `{"limit":51}`, `{"limit":20,"limit":20}`}
		for _, raw := range invalid {
			if _, err = localipc.Call(context.Background(), directory, localipc.Request{Version: localipc.Version, ID: "bad_history", Operation: operation, Payload: json.RawMessage(raw)}); err == nil {
				t.Fatal("unbounded/unknown history request accepted", operation, raw)
			}
		}
	}
	t.Log("PUBLIC_CONTROLLED actual original sandbox journal -> NewDisabled cold -> genuine kernel list/get; zero replay/sign/new job; no Root/Source/issuer authority")
}
func TestNetworkResourceHistoryNilAndEmptyAreDistinct(t *testing.T) {
	request := localipc.Request{Operation: "resource_list", Payload: json.RawMessage(`{}`)}
	response, err := nativeResourceHistory(context.Background(), nil, request, nil)
	if err != nil {
		t.Fatal(err)
	}
	var missing map[string]any
	_ = json.Unmarshal(response.Payload, &missing)
	if missing["code"] != "NOT_SUPPLIED" {
		t.Fatal(missing)
	}
	runner, err := contribution.NewDisabled(filepath.Join(t.TempDir(), "empty.json"))
	if err != nil {
		t.Fatal(err)
	}
	defer runner.Close()
	response, err = nativeResourceHistory(context.Background(), runner, request, nil)
	if err != nil {
		t.Fatal(err)
	}
	var empty map[string]any
	_ = json.Unmarshal(response.Payload, &empty)
	if empty["code"] != "OK" || len(empty["entries"].([]any)) != 0 {
		t.Fatal(empty)
	}
	_ = runner.Close()
	response, err = nativeResourceHistory(context.Background(), runner, request, nil)
	if err != nil {
		t.Fatal(err)
	}
	_ = json.Unmarshal(response.Payload, &empty)
	if empty["code"] != "UNAVAILABLE" {
		t.Fatal("closed service fabricated empty success", empty)
	}
	if _, err = localipc.DecodeResourceHistoryPayload("resource_get", json.RawMessage(`{"id":"`+string(bytes.Repeat([]byte("x"), 129))+`"}`)); err == nil {
		t.Fatal("oversized ID accepted")
	}
	if _, err = localipc.DecodeResourceHistoryPayload("resource_execute", json.RawMessage(`{}`)); err == nil {
		t.Fatal("prefix op accepted")
	}
}
