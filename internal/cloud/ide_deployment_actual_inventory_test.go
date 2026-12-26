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
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// This opt-in test exercises the normal V1 host mux with a fixed IDE build.
// PUBLIC approval and read identity are exclusively from p04ActualRecoveryAuth.
// A V2 artifact version name does not grant the V2/E11 proof contract.
func TestP04InventoryPrivateHostAndCLI(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	const digest = "a05b61ff555c796adb284b69450e8360920418b511e5bb86fded7c1a4b2b18eb"
	parent := os.Getenv("YNX_P04_CLIENT")
	artifact := os.Getenv("YNX_P04_INVENTORY")
	if !filepath.IsAbs(artifact) || !filepath.IsAbs(parent) {
		t.Fatal("supply absolute YNX_P04_CLIENT and YNX_P04_INVENTORY")
	}
	body, err := os.ReadFile(artifact)
	if err != nil || len(body) != 1164 || productHash(body) != digest {
		t.Fatal("inventory-v2 input changed", err)
	}
	script, err := os.ReadFile("../../apps/cloud/tests/cli-inventory.public.mjs")
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	cfg := IDEExistingOCIConfig{
		Binary: os.Getenv("YNX_ACTUAL_OCI_BINARY"), Socket: os.Getenv("YNX_ACTUAL_OCI_SOCKET"), ImageDigest: os.Getenv("YNX_ACTUAL_OCI_IMAGE"),
		StorageRoot: filepath.Join(root, "oci"), ResourceID: "PUBLIC_INV_HOST_" + productHash([]byte(root))[:16],
		ServerOrigin: "https://cloud.invalid", RuntimeOrigin: "https://versions.example.test", TargetEnvironment: "PUBLIC_ISOLATED_CI",
		HTTPPort: 18081, MaxSeconds: 120,
	}
	if ready, err := CheckIDEExistingOCI(ctx, cfg.Binary, cfg.Socket, cfg.ImageDigest); err != nil || !ready.Available {
		t.Fatal("actual OCI target required", err)
	}
	executor, err := NewOCIIDEDeploymentExecutor(cfg)
	if err != nil {
		t.Fatal(err)
	}
	host, err := OpenOriginalPrivateHost(ctx, OriginalPrivateHostConfig{
		Cloud:  Config{StatePath: filepath.Join(root, "state.json"), ObjectDir: filepath.Join(root, "objects")},
		Limits: ServerLimits{MaxConcurrent: 16, RequestsPerMinute: 200},
	})
	if err != nil {
		t.Fatal(err)
	}
	defer func() {
		host.Retire()
		drain, stop := context.WithTimeout(context.Background(), 10*time.Second)
		defer stop()
		if err := host.Join(drain); err != nil {
			t.Error(err)
			return
		}
		if err := host.Close(); err != nil {
			t.Error(err)
		}
	}()
	api, err := host.Server()
	if err != nil {
		t.Fatal(err)
	}
	auth := &p04ActualRecoveryAuth{resource: cfg.ResourceID, origin: cfg.RuntimeOrigin}
	if err := api.EnableIDEDeployments(auth, executor); err != nil {
		t.Fatal(err)
	}
	next, err := host.Handler()
	if err != nil {
		t.Fatal(err)
	}
	var submissions atomic.Int32
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/api/v1/ide/deployments" {
			submissions.Add(1)
		}
		next.ServeHTTP(w, r)
	}))
	defer service.Close()
	node := filepath.Join(parent, "runtime/node")
	receiptDir := filepath.Join(root, "client")
	if err := os.Mkdir(receiptDir, 0700); err != nil {
		t.Fatal(err)
	}
	requestID := "req_inventory_public_" + productHash([]byte(root))[:16]
	cli := func(stage string) IDEDeploymentOperation {
		t.Helper()
		cmd := exec.CommandContext(ctx, node, "--input-type=module", "-e", string(script), service.URL+"/api/v1", filepath.Join(receiptDir, "receipt.json"), stage, requestID)
		cmd.Dir = filepath.Join(parent, "apps/cloud/client")
		cmd.Env = []string{"HOME=" + root, "TMPDIR=" + root, "PATH=/usr/bin:/bin"}
		if stage == "apply" {
			cmd.Stdin = bytes.NewReader(body)
		}
		var stderr bytes.Buffer
		cmd.Stderr = &stderr
		out, err := cmd.Output()
		if err != nil {
			t.Fatal(stage, err, stderr.String())
		}
		var op IDEDeploymentOperation
		if err := json.Unmarshal(out, &op); err != nil {
			t.Fatal(err)
		}
		if op.RequestID != requestID || op.Binding.ContentDigest != digest || op.ResourceID != cfg.ResourceID {
			t.Fatal("unbound original result")
		}
		return op
	}
	// The original executor writes the created identity before exposing a
	// result. Even a broken CLI decoding path must retire only this example.
	defer func() {
		stopCtx, stop := context.WithTimeout(context.Background(), 12*time.Second)
		defer stop()
		record, err := readIDECreatedRecord(filepath.Join(cfg.StorageRoot, "resource-"+productHash([]byte(cfg.ResourceID))+".json"))
		if os.IsNotExist(err) {
			return
		}
		if err != nil {
			t.Error("cannot identify test container", err)
			return
		}
		op := record.Operation
		if op.ResourceID != cfg.ResourceID || op.RequestID != requestID || op.DeploymentID == "" {
			t.Error("wrong container identity")
			return
		}
		if _, err := executor.inspect(stopCtx, op); err != nil {
			t.Error("cannot inspect original", err)
			return
		}
		if _, err := executor.run(stopCtx, "rm", "--force", op.DeploymentID); err != nil {
			t.Error("cleanup", err)
		}
	}()
	op := cli("apply")
	t.Logf("initial state=%s; resolving the same receipt in a fresh CLI process", op.State)
	firstID := op.DeploymentID
	op = cli("resolve")
	if firstID != "" && firstID != op.DeploymentID {
		t.Fatal("CLI resolution changed original deployment")
	}
	if op.State != "running" || op.DeploymentID == "" || op.SlotRevision != "1" {
		t.Fatal("missing initial runtime", op.State)
	}
	origin, err := url.Parse(op.RuntimeURL)
	if err != nil || origin.Scheme != "https" || !strings.HasSuffix(origin.Hostname(), ".versions.example.test") || len(strings.Split(origin.Hostname(), ".")[0]) > 63 {
		t.Fatal("invalid virtual host")
	}
	get := func(path string, owner bool) (int, []byte) {
		t.Helper()
		req, err := http.NewRequestWithContext(ctx, "GET", service.URL+path, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Host = origin.Host
		if owner {
			req.Header.Set("X-P04-CI-Identity", "PUBLIC_OWNER")
		}
		res, err := service.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		got, err := io.ReadAll(io.LimitReader(res.Body, 4096))
		if err != nil {
			t.Fatal(err)
		}
		return res.StatusCode, got
	}
	if code, got := get("/inventory", false); code < 400 || bytes.Contains(got, []byte("pencil")) {
		t.Fatal("anonymous runtime was not denied", code)
	}
	if code, got := get("/", true); code != 200 || !bytes.Contains(got, []byte("/inventory")) {
		t.Fatal("version entry", code)
	}
	code, got := get("/inventory", true)
	const expected = `{"version":"inventory-v2","catalog":[{"sku":"pencil","available":12},{"sku":"notebook","available":5}]}`
	if code != 200 || string(got) != expected {
		t.Fatal("unexpected inventory", code)
	}
	if code, _ := get("/missing", true); code != 404 {
		t.Fatal("missing project path", code)
	}
	after := cli("observe")
	if after.DeploymentID != op.DeploymentID || after.RuntimeURL != op.RuntimeURL || submissions.Load() != 1 {
		t.Fatal("changed operation or repeated deploy")
	}
	t.Logf("PUBLIC V1 host status=running endpoint=%s GET inventory=200 CLI logs and usage observed posts=1", op.RuntimeURL)
}
