package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/internal/developerauthority"
)

func TestV13ProtectedStartupBeforeDB(t *testing.T) {
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	source := filepath.Join(dir, "public-config")
	var config map[string]any
	if err := json.Unmarshal(publicIDESourceRaw(), &config); err != nil {
		t.Fatal(err)
	}
	src := config["source"].(map[string]any)
	src["release"].(map[string]any)["path"] = filepath.Join(dir, "absent-release")
	verifier := src["verifier"].(map[string]any)
	files := verifier["sdkFiles"].([]any)
	check := func(want error) {
		t.Helper()
		raw, err := json.Marshal(config)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(source, raw, 0600); err != nil {
			t.Fatal(err)
		}
		in, owner, err := prepareOriginalIDEDeploymentStartup(context.Background(), source, filepath.Join(dir, "runtime"), nil, true)
		if in != nil || owner != nil || err != want {
			t.Fatalf("protected startup advanced beyond preflight or lost cause: %v", err)
		}
	}
	check(errIDEVerifierEntries)
	for _, name := range []string{"native/original-ide-finite-get-receiver-originals.mjs", "scripts/original-cloud-deployment-execution-approval-v2.mjs"} {
		files = append(files, map[string]any{"path": name, "bytes": 1, "sha256": files[0].(map[string]any)["sha256"]})
	}
	verifier["sdkFiles"] = files
	check(errIDERegistrations)
}

func TestV13VerifierEntrySelection(t *testing.T) {
	files := []developerauthority.OriginalVerifierFile{
		{Path: "native/original-auth-identity-source-verifier.mjs", Bytes: 1},
		{Path: "native/original-ide-finite-get-receiver-originals.mjs", Bytes: 1},
		{Path: "scripts/original-cloud-deployment-execution-approval-v2.mjs", Bytes: 1},
	}
	if err := checkIDEVerifierEntries(files); err != nil {
		t.Fatal(err)
	}
	for i := range files {
		files[i].Bytes = 0
		if checkIDEVerifierEntries(files) != errIDEVerifierEntries {
			t.Fatalf("accepted empty entry %d", i)
		}
		files[i].Bytes = 1
		if checkIDEVerifierEntries(append(files[:i:i], files[i+1:]...)) != errIDEVerifierEntries {
			t.Fatalf("accepted incomplete set %d", i)
		}
	}
}

// Optional release engineering test. Pins apply to a public offline package
// only. Never run a signer, contact a database or import a production release.
func TestV13VerifierDelivery(t *testing.T) {
	root := os.Getenv("CLOUD_QA_VERIFIER_PACKAGE")
	if root == "" {
		t.Skip("no offline SDK selected")
	}
	raw, err := os.ReadFile(filepath.Join(root, "verifier-inventory.json"))
	if err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256(raw)
	if hex.EncodeToString(sum[:]) != os.Getenv("CLOUD_QA_VERIFIER_INVENTORY_SHA256") {
		t.Fatal("verifier inventory changed")
	}
	var inventory struct {
		Files []developerauthority.OriginalVerifierFile
	}
	if err := json.Unmarshal(raw, &inventory); err != nil {
		t.Fatal(err)
	}
	if err := checkIDEVerifierEntries(inventory.Files); err != nil {
		t.Fatal(err)
	}
	cfg := developerauthority.OriginalSourceVerifierConfig{
		Node:    developerauthority.OriginalVerifierFile{Path: os.Getenv("CLOUD_QA_VERIFIER_NODE"), Bytes: 120582384, SHA256: "0f12fe7fbbaf1731081371967148b3de6e4bc585cabe23489599045e56954aea"},
		SDKRoot: filepath.Join(root, "verifier-sdk"), SDKFiles: inventory.Files,
	}
	owner, err := developerauthority.OpenOriginalSourceVerifier(cfg)
	if owner != nil {
		defer func() {
			if closeErr := owner.Close(); closeErr != nil {
				t.Error(closeErr)
			}
		}()
	}
	if err != nil || owner == nil {
		t.Fatalf("original SDK file retention failed: %v", err)
	}
	t.Logf("original verifier held %d files, no authority issued", len(inventory.Files))
}
