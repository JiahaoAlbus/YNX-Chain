package main

import (
	"context"
	"debug/buildinfo"
	"encoding/json"
	"os/exec"
	"testing"
	"time"
)

func TestTransactionCLIBuildInfo(t *testing.T) {
	binary := wholeAttemptTestBinary(t)
	embedded, err := buildinfo.ReadFile(binary)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, binary, "--build-info")
	command.Dir, command.Env = t.TempDir(), []string{}
	raw, err := command.Output()
	if err != nil {
		t.Fatalf("read CLI build info: %v", err)
	}
	var got transactionCLIBuildInfo
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	settings := make(map[string]string, len(embedded.Settings))
	for _, setting := range embedded.Settings {
		settings[setting.Key] = setting.Value
	}
	if got.GoVersion != embedded.GoVersion || got.Commit != settings["vcs.revision"] {
		t.Fatalf("reported build info disagrees with executable metadata: %s", raw)
	}
	switch settings["vcs.modified"] {
	case "true", "false":
		if got.Modified == nil || *got.Modified != (settings["vcs.modified"] == "true") {
			t.Fatalf("reported modified state disagrees with executable metadata: %s", raw)
		}
	default:
		if got.Modified != nil {
			t.Fatalf("reported modified state without embedded metadata: %s", raw)
		}
	}
}
