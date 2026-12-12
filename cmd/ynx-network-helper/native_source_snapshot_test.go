package main_test

import (
	"os/exec"
	"testing"
)

func TestNetworkNativeSourceSnapshot(t *testing.T) {
	if out, err := exec.Command("node", "--test", "../../apps/network/qa/native-source-inputs.test.mjs").CombinedOutput(); err != nil {
		t.Fatalf("normal native dependency provenance: %v %s", err, out)
	} else {
		t.Logf("%s", out)
	}
}
