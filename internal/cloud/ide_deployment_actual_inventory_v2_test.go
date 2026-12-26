//go:build cloud_oci_actual && cloud_oci_recovery && cloud_inventory

package cloud

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

type p04InventoryV2PublicReadAuthority struct {
	*p04V2ReadbackSource
	*p04ActualRecoveryAuth
}

// The SDK produces V2 DATA and the actual OCI runs the IDE's bytes. The
// locally supplied current callback is PUBLIC testing, not Auth admission.
func TestP04ActualOCIInventoryV2(t *testing.T) {
	ctx := context.Background()
	inventory, client, fixture := os.Getenv("YNX_P04_INVENTORY"), os.Getenv("YNX_P04_CLIENT"), os.Getenv("YNX_P04_FIXTURE")
	for _, path := range []string{inventory, client, fixture} {
		if !filepath.IsAbs(path) || filepath.Clean(path) != path {
			t.Fatal("absolute YNX_P04_INVENTORY, YNX_P04_CLIENT and YNX_P04_FIXTURE required")
		}
	}
	body, err := os.ReadFile(inventory)
	if err != nil || productHash(body) != "a05b61ff555c796adb284b69450e8360920418b511e5bb86fded7c1a4b2b18eb" {
		t.Fatal("IDE artifact differs", err)
	}
	node := filepath.Join(client, "runtime/node")
	script := `import fs from 'node:fs';import {createDeploymentManifestV2DATA,bindDeploymentV2Bytes} from '@ynx-chain/open-protocol/deployment-v2';const f=JSON.parse(fs.readFileSync(process.argv[2]));const b=fs.readFileSync(process.argv[1]);f.manifest.artifact.content=bindDeploymentV2Bytes(b);f.manifest.artifact.size=String(b.length);const x=createDeploymentManifestV2DATA(f.manifest,b);process.stdout.write(JSON.stringify({payload:Buffer.from(x.payloadOriginal).toString('base64')}));`
	cmd := exec.Command(node, "--input-type=module", "-e", script, inventory, fixture)
	cmd.Dir = filepath.Join(client, "apps/cloud/client")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatal("SDK V2 DATA", err, string(out))
	}
	var wire struct {
		Payload []byte `json:"payload"`
	}
	if err = json.Unmarshal(out, &wire); err != nil {
		t.Fatal(err)
	}
	codec, err := NewIDEDeploymentV2Codec(node, filepath.Join(client, "apps/cloud/client/deployment-v2-bridge.mjs"))
	if err != nil {
		t.Fatal(err)
	}
	held, err := ReadIDEDeploymentArtifactV2(ctx, codec, bytes.NewReader(wire.Payload), bytes.NewReader(body), nil, MaxMultipartBytes)
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	if err = os.Chmod(root, 0755); err != nil {
		t.Fatal(err)
	}
	cfg := IDEExistingOCIConfig{Binary: os.Getenv("YNX_ACTUAL_OCI_BINARY"), Socket: os.Getenv("YNX_ACTUAL_OCI_SOCKET"), ImageDigest: os.Getenv("YNX_ACTUAL_OCI_IMAGE"), StorageRoot: filepath.Join(root, "runtime"), ResourceID: "PUBLIC_INVENTORY_" + productHash([]byte(root))[:16], TargetEnvironment: held.Manifest().Environment, ServerOrigin: "https://cloud.invalid", RuntimeOrigin: "https://inventory.example.test", HTTPPort: 18080, MaxSeconds: 120}
	ready, err := CheckIDEExistingOCI(ctx, cfg.Binary, cfg.Socket, cfg.ImageDigest)
	if err != nil || !ready.Available {
		t.Fatal("OCI preflight", ready, err)
	}
	e, err := NewOCIIDEDeploymentExecutor(cfg)
	if err != nil {
		t.Fatal(err)
	}
	m, mb, cb := held.Manifest(), held.Binding(), held.ContentBinding()
	op := IDEDeploymentOperation{RequestID: "req_public_inventory_v2_001", ManifestVersion: "2", ManifestV2: &m, ManifestBinding: &mb, ContentBinding: &cb, ArtifactSHA256: productHash(body), ManifestSHA256: productHash(wire.Payload), ApprovalSHA256: productHash([]byte("PUBLIC_APPROVAL")), CatalogProjectID: "PUBLIC_DISTINCT_CATALOG_PROJECTION", PublisherID: "PUBLIC_PUBLISHER", ResourceID: cfg.ResourceID, RuntimeSeconds: 120, ResourceApprovalRef: "PUBLIC_RESOURCE_APPROVAL", ExpectedSlotRevision: "0"}
	_, applyErr := e.ApplyExistingV2(ctx, op, "PUBLIC_OWNER", time.Now().Add(3*time.Minute), bytes.NewReader(body), func() error { return nil })
	record, err := readIDECreatedRecord(filepath.Join(cfg.StorageRoot, "resource-"+productHash([]byte(cfg.ResourceID))+".json"))
	if err != nil || record.Operation.DeploymentID == "" {
		t.Fatal("no confirmed original container", applyErr, err)
	}
	op = record.Operation
	defer func() {
		if _, x := e.inspect(ctx, op); x != nil {
			t.Error("cannot verify original cleanup", x)
			return
		}
		if _, x := e.run(ctx, "rm", "--force", op.DeploymentID); x != nil {
			t.Error("cleanup original", x)
		}
	}()
	var state IDEDeploymentResult
	for i := 0; i < 30; i++ {
		state, err = e.ObserveOriginal(ctx, op)
		if err == nil && state.State == "running" {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if err != nil || state.State != "running" {
		t.Fatal("original runtime", state, err, applyErr)
	}
	head, err := e.RoundTripProject(ctx, op, &http.Request{Method: "HEAD", URL: &url.URL{Path: "/"}, Header: make(http.Header)})
	if err != nil {
		t.Fatal("original HEAD", err)
	}
	_ = head.Body.Close()
	if head.StatusCode != http.StatusNoContent {
		t.Fatal("original HEAD status", head.StatusCode)
	}
	resp, err := e.RoundTripProject(ctx, op, &http.Request{Method: "GET", URL: &url.URL{Path: "/inventory"}, Header: make(http.Header)})
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if err != nil || resp.StatusCode != 200 {
		t.Fatal("inventory HTTP", resp.StatusCode, err)
	}
	var result struct {
		Version string `json:"version"`
	}
	if json.Unmarshal(raw, &result) != nil || result.Version != "inventory-v2" {
		t.Fatal("inventory V2 response differs")
	}
	if _, err = e.Logs(ctx, op, 4096); err != nil {
		t.Fatal("original logs", err)
	}
	// PUBLIC fixture authorization exercises the real HTTP service and journal;
	// it is not the original Auth or a protected receiver.
	svc, err := New(Config{StatePath: filepath.Join(root, "state.json"), ObjectDir: filepath.Join(root, "objects")})
	if err != nil {
		t.Fatal(err)
	}
	defer svc.Close()
	server := NewServer(svc)
	base := &p04ActualRecoveryAuth{resource: cfg.ResourceID, origin: cfg.RuntimeOrigin}
	source := &p04InventoryV2PublicReadAuthority{p04V2ReadbackSource: &p04V2ReadbackSource{}, p04ActualRecoveryAuth: base}
	if err = server.EnableIDEDeployments(base, e); err != nil {
		t.Fatal(err)
	}
	if err = server.EnableIDEDeploymentV2Authority(source); err != nil {
		t.Fatal(err)
	}
	prior, _, err := server.ideDeployments.journal.begin("PUBLIC_OWNER", op)
	if err != nil {
		t.Fatal("journal begin", err)
	}
	// Use the same observed-result transition as the HTTP read path. A
	// hand-built running row can lose RuntimeKind and fail the next live read.
	prior, err = server.ideDeployments.acceptObservedResult("PUBLIC_OWNER", prior, state, func() error { return nil })
	if err != nil || prior.RuntimeKind != "node-http-project" || prior.SlotRevision != "1" || prior.DeploymentID != op.DeploymentID {
		t.Fatal("original runtime transition", err)
	}
	if _, err = e.Logs(ctx, prior, 64<<10); err != nil {
		t.Fatal("journal original logs", err)
	}
	for _, suffix := range []string{"", "/logs"} {
		req := httptest.NewRequest("GET", "/api/v1/ide/deployments/"+op.RequestID+suffix, nil)
		req.Header.Set("X-P04-Public-Read", "PUBLIC_V2_ORIGINAL_READER")
		req.Header.Set("X-P04-CI-Identity", "PUBLIC_OWNER")
		w := httptest.NewRecorder()
		server.Handler().ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("PUBLIC service read %s: %d %s", suffix, w.Code, w.Body.String())
		}
	}
	listener := httptest.NewServer(server.Handler())
	defer listener.Close()
	readScript := `import fs from 'node:fs';import {YNXCloudClient} from '../sdk/index.js';import {CloudDeploymentV2Client} from './deployment-v2-client.mjs';import {bindDeploymentV2Bytes} from '@ynx-chain/open-protocol/deployment-v2';const f=JSON.parse(fs.readFileSync(process.argv[2])),b=fs.readFileSync(process.argv[1]);f.manifest.artifact.content=bindDeploymentV2Bytes(b);f.manifest.artifact.size=String(b.length);const sdk=new YNXCloudClient({endpoint:process.argv[3]+'/api/v1',product:'cloud',getDeploymentRequestHeaders:async()=>({'X-P04-CI-Identity':'PUBLIC_OWNER','X-P04-Public-Read':'PUBLIC_V2_ORIGINAL_READER'})});const c=new CloudDeploymentV2Client(sdk),s=c.prepare(f.manifest,b,{requestId:'req_public_inventory_v2_001',expectedSlotRevision:'0'}).selection;const {operation:op,logs,publicReadiness}=await c.inspectRuntime(s);if(logs.runtimeLogSource!=="original-resource"||!logs.runtimeLogs.includes("inventory-v2 ready")||!logs.runtimeLogs.includes("inventory-v2 inventory read")||op.state!=="running"||op.runtimeUrl!==process.argv[5]||publicReadiness!=="NOT_ASSERTED"||op.deploymentId!==logs.deploymentId||op.deploymentId!==process.argv[4])throw Error('instance differs');process.stdout.write('PUBLIC_CLI_OK');`
	readCmd := exec.Command(node, "--input-type=module", "-e", readScript, inventory, fixture, listener.URL, op.DeploymentID, state.RuntimeURL)
	readCmd.Dir = filepath.Join(client, "apps/cloud/client")
	cliOut, err := readCmd.CombinedOutput()
	if err != nil || string(cliOut) != "PUBLIC_CLI_OK" {
		t.Fatal("PUBLIC original client", err, string(cliOut))
	}
}
