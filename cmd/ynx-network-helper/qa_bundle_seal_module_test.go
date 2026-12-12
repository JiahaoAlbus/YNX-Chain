package main_test

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// Existing ./cmd/... CI discovers this wrapper. The Node suite uses PUBLIC
// synthetic Mach-O files and a mocked fixed codesign child; it never builds,
// signs or launches an actual Darwin candidate and grants no qualification.
func TestNetworkQABundleSealModule(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Fatal("Node is required for the QA bundle artifact consistency controls")
	}
	root, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, node, "--test", filepath.Join(root, "apps/network/qa/bundle-seal.test.mjs"))
	cmd.Dir = root
	cmd.Env = append(os.Environ(), "TMPDIR="+t.TempDir())
	raw, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("PUBLIC QA seal consistency controls: %v\n%s", err, raw)
	}
	t.Logf("PUBLIC CONTROL only, no Darwin signing qualification:\n%s", raw)
}
