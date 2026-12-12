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

func TestP04RestoreStateFileCLI(t *testing.T) {
	if os.Getenv("P04_RESTORE_CLI_CHILD") == "1" {
		var args []string
		if json.Unmarshal([]byte(os.Getenv("P04_RESTORE_CLI_ARGS")), &args) != nil {
			os.Exit(90)
		}
		flag.CommandLine = flag.NewFlagSet("ynx-cloudd", flag.ExitOnError)
		os.Args = append([]string{"ynx-cloudd"}, args...)
		main()
		os.Exit(0)
	}
	root := t.TempDir()
	name := "custom-state.json"
	source, backup := filepath.Join(root, "source"), filepath.Join(root, "backup")
	state := filepath.Join(source, name)
	s, err := cloud.New(cloud.Config{StatePath: state})
	if err != nil {
		t.Fatal(err)
	}
	const owner = "ynx1publiccloudowner000000000001"
	object, err := s.Create(context.Background(), owner, cloud.CreateObjectRequest{Kind: cloud.KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	original, err := os.ReadFile(state)
	if err != nil {
		t.Fatal(err)
	}
	var snapshot struct {
		Integrity string `json:"integrityHash"`
	}
	if err = json.Unmarshal(original, &snapshot); err != nil || len(snapshot.Integrity) != 64 {
		t.Fatal("invalid fixture state")
	}
	journal, err := json.Marshal(map[string]any{"version": 1, "state": "pending", "action": "PUBLIC.restore", "previous": snapshot.Integrity, "integrity": strings.Repeat("a", 64)})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(state+".object-commit", journal, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = cloud.CreateRecoveryBackup(source, backup, "PUBLIC", time.Now()); err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	run := func(args ...string) ([]byte, error) {
		t.Helper()
		raw, marshalErr := json.Marshal(args)
		if marshalErr != nil {
			t.Fatal(marshalErr)
		}
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, exe, "-test.run=^TestP04RestoreStateFileCLI$")
		cmd.Env = []string{"P04_RESTORE_CLI_CHILD=1", "P04_RESTORE_CLI_ARGS=" + string(raw)}
		output, runErr := cmd.CombinedOutput()
		if ctx.Err() != nil {
			t.Fatalf("CLI did not terminate: %v", ctx.Err())
		}
		return output, runErr
	}
	for _, invalid := range []string{"", "../custom-state.json", "/tmp/escape", "missing.json", "recovery-manifest.json"} {
		target := filepath.Join(root, "reject-"+strings.ReplaceAll(invalid, "/", "_"))
		if output, err := run("-restore", backup, "-data", target, "-restore-state-file="+invalid); err == nil {
			t.Fatalf("accepted %q: %s", invalid, output)
		}
		if _, err := os.Lstat(target); !os.IsNotExist(err) {
			t.Fatalf("published rejected destination %q: %v", invalid, err)
		}
	}
	if output, err := run("-restore-state-file=" + name); err == nil || !bytes.Contains(output, []byte("requires -restore")) {
		t.Fatalf("standalone option: %q %v", output, err)
	}
	existing := filepath.Join(root, "existing")
	if err = os.Mkdir(existing, 0700); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(existing, "sentinel"), []byte("PUBLIC"), 0600); err != nil {
		t.Fatal(err)
	}
	if output, err := run("-restore", backup, "-data", existing, "-restore-state-file", name); err == nil {
		t.Fatalf("overwrote existing: %s", output)
	}
	if b, err := os.ReadFile(filepath.Join(existing, "sentinel")); err != nil || string(b) != "PUBLIC" {
		t.Fatalf("existing destination changed: %v", err)
	}
	// The participating service holds the same parent lock as the CLI recovery.
	lockService, err := cloud.New(cloud.Config{StatePath: filepath.Join(root, "holder", "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	blocked := filepath.Join(root, "blocked")
	if output, err := run("-restore", backup, "-data", blocked, "-restore-state-file", name); err == nil {
		t.Fatalf("bypassed owner: %s", output)
	}
	if err = lockService.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Lstat(blocked); !os.IsNotExist(err) {
		t.Fatalf("busy restore published: %v", err)
	}
	restored := filepath.Join(root, "restored")
	output, err := run("-restore", backup, "-data", restored, "-restore-state-file", name)
	if err != nil || !bytes.Contains(output, []byte("normal service startup uses state.json")) {
		t.Fatalf("explicit restore: %q %v", output, err)
	}
	if b, err := os.ReadFile(filepath.Join(restored, name)); err != nil || !bytes.Equal(b, original) {
		t.Fatalf("snapshot mismatch: %v", err)
	}
	if b, err := os.ReadFile(filepath.Join(restored, name+".object-commit")); err != nil || !bytes.Equal(b, journal) {
		t.Fatalf("pending journal mismatch: %v", err)
	}
	observation, err := cloud.ObserveOriginalPendingCommit(filepath.Join(restored, name))
	if err != nil || observation.Outcome != "NOT_APPLIED" {
		t.Fatalf("original observation: %#v %v", observation, err)
	}
	if err = os.Rename(source, filepath.Join(root, "preserved")); err != nil {
		t.Fatal(err)
	}
	s, err = cloud.New(cloud.Config{StatePath: filepath.Join(restored, name)})
	if err != nil {
		t.Fatal(err)
	}
	if _, body, err := s.Content(owner, object.ID, 1); err != nil || string(body) != "PUBLIC" {
		t.Fatalf("restored object: %q %v", body, err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(filepath.Join(restored, name+".object-commit")); err != nil || !bytes.Equal(b, journal) {
		t.Fatalf("cold restart changed journal: %v", err)
	}
	if b, err := os.ReadFile(filepath.Join(root, "preserved", name)); err != nil || !bytes.Equal(b, original) {
		t.Fatalf("original snapshot changed: %v", err)
	}
	if err = os.WriteFile(filepath.Join(backup, name), []byte("PUBLIC tampered"), 0600); err != nil {
		t.Fatal(err)
	}
	tampered := filepath.Join(root, "tampered")
	if out, err := run("-restore", backup, "-data", tampered, "-restore-state-file", name); err == nil {
		t.Fatalf("accepted tampered backup: %s", out)
	}
	if _, err = os.Lstat(tampered); !os.IsNotExist(err) {
		t.Fatalf("tampered restore published: %v", err)
	}
}

func TestP04RestoreDefaultStateFileCLI(t *testing.T) {
	if os.Getenv("P04_DEFAULT_RESTORE_CLI_CHILD") == "1" {
		flag.CommandLine = flag.NewFlagSet("ynx-cloudd", flag.ExitOnError)
		os.Args = []string{"ynx-cloudd", "-restore", os.Getenv("P04_DEFAULT_RESTORE_BACKUP"), "-data", os.Getenv("P04_DEFAULT_RESTORE_DEST")}
		main()
		os.Exit(0)
	}
	root := t.TempDir()
	source, backup, dest := filepath.Join(root, "source"), filepath.Join(root, "backup"), filepath.Join(root, "dest")
	s, err := cloud.New(cloud.Config{StatePath: filepath.Join(source, "state.json")})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err = cloud.CreateRecoveryBackup(source, backup, "PUBLIC", time.Now()); err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestP04RestoreDefaultStateFileCLI$")
	cmd.Env = []string{"P04_DEFAULT_RESTORE_CLI_CHILD=1", "P04_DEFAULT_RESTORE_BACKUP=" + backup, "P04_DEFAULT_RESTORE_DEST=" + dest}
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("default restore: %q %v", out, err)
	}
	if _, err = os.Stat(filepath.Join(dest, "state.json")); err != nil {
		t.Fatalf("default state missing: %v", err)
	}
}
