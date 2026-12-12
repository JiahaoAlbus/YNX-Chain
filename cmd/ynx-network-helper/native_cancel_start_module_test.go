package main_test

import (
	"context"
	"os/exec"
	"testing"
	"time"
)

// Only the new exact original node-start cancellation delta; no GUI or old
// bridge timeout/resolve/full-Native groups are executed by this CI entry.
func TestNetworkNativeCancelStartModule(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, "node", "--test", "../../apps/network/qa/native-cancel-start.test.mjs")
	if raw, err := command.CombinedOutput(); err != nil {
		t.Fatalf("actual original node-start cancellation: %v %s", err, raw)
	} else {
		t.Log(string(raw))
	}
}
