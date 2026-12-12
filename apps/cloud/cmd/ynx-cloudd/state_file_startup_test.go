package main

import (
	"bytes"
	"context"
	"encoding/json"
	"flag"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/JiahaoAlbus/YNX-Chain/internal/cloud"
)

func TestP04StateFileOriginalStartupProcess(t *testing.T) {
	if os.Getenv("P04_STATE_START_CHILD") == "1" {
		var args []string
		if json.Unmarshal([]byte(os.Getenv("P04_STATE_START_ARGS")), &args) != nil {
			os.Exit(90)
		}
		flag.CommandLine = flag.NewFlagSet("ynx-cloudd", flag.ExitOnError)
		os.Args = append([]string{"ynx-cloudd"}, args...)
		main()
		os.Exit(0)
	}
	root := t.TempDir()
	source, backup, dest := filepath.Join(root, "source"), filepath.Join(root, "backup"), filepath.Join(root, "dest")
	name := "original-custom.json"
	const owner = "ynx1publiccloudowner000000000001"
	s, err := cloud.New(cloud.Config{StatePath: filepath.Join(source, name)})
	if err != nil {
		t.Fatal(err)
	}
	object, err := s.Create(context.Background(), owner, cloud.CreateObjectRequest{Kind: cloud.KindFile, Name: "PUBLIC", Content: []byte("PUBLIC")})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	state, err := os.ReadFile(filepath.Join(source, name))
	if err != nil {
		t.Fatal(err)
	}
	var original struct {
		Integrity string `json:"integrityHash"`
	}
	if err = json.Unmarshal(state, &original); err != nil || len(original.Integrity) != 64 {
		t.Fatal("invalid PUBLIC snapshot")
	}
	journal, err := json.Marshal(map[string]any{"version": 1, "state": "pending", "action": "PUBLIC.original", "previous": original.Integrity, "integrity": strings.Repeat("a", 64)})
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(source, name+".object-commit"), journal, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = cloud.CreateRecoveryBackup(source, backup, "PUBLIC", time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err = cloud.RestoreRecoveryBackupWithStateFile(backup, dest, name); err != nil {
		t.Fatal(err)
	}
	if err = os.Rename(source, filepath.Join(root, "preserved")); err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	command := func(args ...string) *exec.Cmd {
		raw, marshalErr := json.Marshal(args)
		if marshalErr != nil {
			t.Fatal(marshalErr)
		}
		cmd := exec.Command(exe, "-test.run=^TestP04StateFileOriginalStartupProcess$")
		cmd.Env = []string{"P04_STATE_START_CHILD=1", "P04_STATE_START_ARGS=" + string(raw)}
		return cmd
	}
	if out, err := command("-addr", "127.0.0.1:0", "-data", dest).CombinedOutput(); err == nil {
		t.Fatalf("default startup accepted restored custom original: %s", out)
	}
	if _, err := os.Lstat(filepath.Join(dest, "state.json")); !os.IsNotExist(err) {
		t.Fatalf("default startup published a different state: %v", err)
	}
	for _, bad := range []string{"", "../original-custom.json", "/tmp/foreign", "missing.json", "recovery-manifest.json"} {
		cmd := command("-addr", "127.0.0.1:0", "-data", dest, "-state-file="+bad)
		if out, err := cmd.CombinedOutput(); err == nil {
			t.Fatalf("accepted wrong state name %q: %s", bad, out)
		}
		if _, err := os.Lstat(filepath.Join(dest, "state.json")); !os.IsNotExist(err) {
			t.Fatalf("wrong name created default state: %v", err)
		}
	}
	probe, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := probe.Addr().String()
	if err = probe.Close(); err != nil {
		t.Fatal(err)
	}
	cmd := command("-addr", addr, "-data", dest, "-state-file", name)
	var output bytes.Buffer
	cmd.Stdout, cmd.Stderr = &output, &output
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	finished := false
	t.Cleanup(func() {
		if !finished {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	})
	client := &http.Client{Timeout: 300 * time.Millisecond}
	deadline := time.Now().Add(15 * time.Second)
	ready := false
	for time.Now().Before(deadline) {
		response, e := client.Get("http://" + addr + "/health/live")
		if e == nil {
			response.Body.Close()
			if response.StatusCode == http.StatusOK {
				ready = true
				break
			}
		}
		time.Sleep(50 * time.Millisecond)
	}
	if !ready {
		t.Fatal("isolated service did not become ready")
	}
	other, err := cloud.New(cloud.Config{StatePath: filepath.Join(dest, name), RequireExistingState: true})
	if err == nil {
		_ = other.Close()
		t.Fatal("second process bypassed owner")
	}
	if !strings.Contains(err.Error(), "writer is already held") {
		t.Fatalf("unexpected owner rejection: %v", err)
	}
	if err = cmd.Process.Kill(); err != nil {
		t.Fatal(err)
	}
	_ = cmd.Wait()
	finished = true
	if b, err := os.ReadFile(filepath.Join(dest, name)); err != nil || !bytes.Equal(b, state) {
		t.Fatalf("cold state changed: %v", err)
	}
	if b, err := os.ReadFile(filepath.Join(dest, name+".object-commit")); err != nil || !bytes.Equal(b, journal) {
		t.Fatalf("cold pending changed: %v", err)
	}
	if _, err = os.Lstat(filepath.Join(dest, "state.json")); !os.IsNotExist(err) {
		t.Fatalf("created default state: %v", err)
	}
	observe := command("-data", dest, "-state-file", name, "-observe-pending")
	raw, err := observe.Output()
	if err != nil {
		t.Fatalf("original observer: %v", err)
	}
	var result struct {
		Outcome string `json:"outcome"`
		Replay  bool   `json:"replayAuthorized"`
	}
	if err = json.Unmarshal(raw, &result); err != nil || result.Outcome != "NOT_APPLIED" || result.Replay {
		t.Fatalf("original observation: %s %v", raw, err)
	}
	s, err = cloud.New(cloud.Config{StatePath: filepath.Join(dest, name), RequireExistingState: true})
	if err != nil {
		t.Fatal(err)
	}
	if _, data, err := s.Content(owner, object.ID, 1); err != nil || string(data) != "PUBLIC" {
		t.Fatalf("original restored object: %q %v", data, err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(filepath.Join(dest, name+".object-commit")); err != nil || !bytes.Equal(b, journal) {
		t.Fatalf("reopen changed pending: %v", err)
	}
}

func TestP04LegacyStateAmbiguityCLI(t *testing.T) {
	if os.Getenv("P04_LEGACY_AMBIGUITY_CHILD") == "1" {
		flag.CommandLine = flag.NewFlagSet("ynx-cloudd", flag.ExitOnError)
		os.Args = []string{"ynx-cloudd", "-addr", "127.0.0.1:0", "-data", os.Getenv("P04_LEGACY_AMBIGUITY_DIR")}
		main()
		os.Exit(0)
	}
	dir := filepath.Join(t.TempDir(), "legacy")
	original := filepath.Join(dir, "custom.json")
	s, err := cloud.New(cloud.Config{StatePath: original})
	if err != nil {
		t.Fatal(err)
	}
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(original)
	if err != nil {
		t.Fatal(err)
	}
	journal, err := os.ReadFile(original + ".object-commit")
	if err != nil {
		t.Fatal(err)
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestP04LegacyStateAmbiguityCLI$")
	cmd.Env = []string{"P04_LEGACY_AMBIGUITY_CHILD=1", "P04_LEGACY_AMBIGUITY_DIR=" + dir}
	out, err := cmd.CombinedOutput()
	if ctx.Err() != nil {
		t.Fatalf("service did not refuse startup: %v", ctx.Err())
	}
	if err == nil || !bytes.Contains(out, []byte("another possible original state or journal")) {
		t.Fatalf("ambiguous startup: %q %v", out, err)
	}
	if _, err = os.Lstat(filepath.Join(dir, "state.json")); !os.IsNotExist(err) {
		t.Fatalf("default state created: %v", err)
	}
	if after, err := os.ReadFile(original); err != nil || !bytes.Equal(after, before) {
		t.Fatalf("original state changed: %v", err)
	}
	if after, err := os.ReadFile(original + ".object-commit"); err != nil || !bytes.Equal(after, journal) {
		t.Fatalf("original journal changed: %v", err)
	}
}
