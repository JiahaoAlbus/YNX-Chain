package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/cloud"
)

func TestP04OriginalStateEvidenceCLI(t *testing.T) {
	if os.Getenv("P04_EVIDENCE_CHILD") == "1" {
		var args []string
		if json.Unmarshal([]byte(os.Getenv("P04_EVIDENCE_ARGS")), &args) != nil {
			os.Exit(90)
		}
		flag.CommandLine = flag.NewFlagSet("ynx-cloudd", flag.ExitOnError)
		os.Args = append([]string{"ynx-cloudd"}, args...)
		main()
		os.Exit(0)
	}
	dir := filepath.Join(t.TempDir(), "data")
	state := filepath.Join(dir, "state.json")
	s, err := cloud.New(cloud.Config{StatePath: state})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(state)
	if err != nil {
		t.Fatal(err)
	}
	backup := filepath.Join(dir, "explicit-backup")
	if err = os.WriteFile(backup, before, 0600); err != nil {
		t.Fatal(err)
	}
	journal, err := os.ReadFile(state + ".object-commit")
	if err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	run := func(args ...string) ([]byte, error) {
		raw, _ := json.Marshal(args)
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, exe, "-test.run=^TestP04OriginalStateEvidenceCLI$")
		cmd.Env = []string{"P04_EVIDENCE_CHILD=1", "P04_EVIDENCE_ARGS=" + string(raw)}
		out, err := cmd.CombinedOutput()
		if ctx.Err() != nil {
			t.Fatalf("CLI timeout: %v", ctx.Err())
		}
		return out, err
	}
	out, err := run("-data", dir, "-state-file", "state.json", "-inspect-state-backup", "explicit-backup")
	if err != nil {
		t.Fatalf("inspect: %q %v", out, err)
	}
	var evidence cloud.OriginalStateEvidence
	if err = json.Unmarshal(out, &evidence); err != nil || !evidence.ByteIdentical || evidence.MigrationRelation != "NOT_PROVEN" || evidence.JournalState != "CLEAR" || evidence.SnapshotOutcome != "UNKNOWN" || !evidence.ObservationOnly || evidence.ReplayAuthorized {
		t.Fatalf("evidence: %q %v", out, err)
	}
	for _, args := range [][]string{{"-data", dir, "-inspect-state-backup", "explicit-backup"}, {"-data", dir, "-state-file", "state.json", "-inspect-state-backup", "../explicit-backup"}, {"-data", dir, "-state-file", "state.json", "-inspect-state-backup", "explicit-backup", "-observe-pending"}} {
		if out, err = run(args...); err == nil {
			t.Fatalf("invalid args accepted: %q", out)
		}
	}
	for path, want := range map[string][]byte{state: before, backup: before, state + ".object-commit": journal} {
		if got, err := os.ReadFile(path); err != nil || !bytes.Equal(got, want) {
			t.Fatalf("original changed: %s %v", path, err)
		}
	}
}
