package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/cloud"
)

func TestP04ObservePendingCLIOriginalNotApplied(t *testing.T) {
	if os.Getenv("P04_OBSERVE_CLI_CHILD") == "1" {
		flag.CommandLine = flag.NewFlagSet("ynx-cloudd", flag.ExitOnError)
		os.Args = []string{"ynx-cloudd", "-data", os.Getenv("P04_OBSERVE_CLI_DIR"), "-observe-pending"}
		main()
		os.Exit(0)
	}
	dir := filepath.Join(t.TempDir(), "data")
	statePath := filepath.Join(dir, "state.json")
	s, err := cloud.New(cloud.Config{StatePath: statePath})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(statePath)
	if err != nil {
		t.Fatal(err)
	}
	var state struct {
		Integrity string `json:"integrityHash"`
	}
	if err = json.Unmarshal(before, &state); err != nil || len(state.Integrity) != 64 {
		t.Fatalf("PUBLIC state: %v", err)
	}
	intent, err := json.Marshal(map[string]any{"version": 1, "state": "pending", "action": "PUBLIC.observe", "previous": state.Integrity, "integrity": strings.Repeat("a", 64)})
	if err != nil {
		t.Fatal(err)
	}
	journal := statePath + ".object-commit"
	if err = os.WriteFile(journal, intent, 0600); err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestP04ObservePendingCLIOriginalNotApplied$")
	cmd.Env = []string{"P04_OBSERVE_CLI_CHILD=1", "P04_OBSERVE_CLI_DIR=" + dir}
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("observation process: %v", err)
	}
	var observed cloud.ObjectCommitObservation
	if err = json.Unmarshal(out, &observed); err != nil || observed.Action != "PUBLIC.observe" || observed.Outcome != "NOT_APPLIED" {
		t.Fatalf("observation: %q %v", out, err)
	}
	var boundary struct {
		ObservationOnly  bool  `json:"observationOnly"`
		ReplayAuthorized *bool `json:"replayAuthorized"`
	}
	if err = json.Unmarshal(out, &boundary); err != nil || !boundary.ObservationOnly || boundary.ReplayAuthorized == nil || *boundary.ReplayAuthorized {
		t.Fatalf("observation boundary: %q %v", out, err)
	}
	after, err := os.ReadFile(statePath)
	if err != nil || !bytes.Equal(before, after) {
		t.Fatalf("snapshot changed: %v", err)
	}
	afterIntent, err := os.ReadFile(journal)
	if err != nil || !bytes.Equal(intent, afterIntent) {
		t.Fatalf("journal changed: %v", err)
	}
}
