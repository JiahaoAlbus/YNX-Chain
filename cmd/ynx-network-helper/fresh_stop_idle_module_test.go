package main_test

import (
	"context"
	"os/exec"
	"runtime"
	"testing"
	"time"
)

func TestNetworkFreshStopIdleModule(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("original Native process image and STOP idle fixture is Darwin")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 130*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "node", "../../apps/network/qa/fresh-stop-idle-qa.mjs")
	raw, err := cmd.CombinedOutput()
	t.Log(string(raw))
	if err != nil {
		t.Fatal("actual idle event-wait and replaced-custody controls failed", err)
	}
}
