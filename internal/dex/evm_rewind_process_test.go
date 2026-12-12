package dex

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func rewindProcessConfig(dir string) EVMPollerConfig {
	return EVMPollerConfig{RPCURL: "http://unused.invalid", Factory: "0x00000000000000000000000000000000000000f1", StartBlock: 100, CursorPath: filepath.Join(dir, "cursor.json"), CursorSecret: testSecret}
}

// This helper is run only in a child with a private temporary directory.
func TestEVMRewindCrashHelper(t *testing.T) {
	dir, stage := os.Getenv("YNX_DEX_TEST_REWIND_DIR"), os.Getenv("YNX_DEX_TEST_REWIND_STAGE")
	if dir == "" {
		return
	}
	store, err := OpenStore(filepath.Join(dir, "state.json"), testSecret)
	if err != nil {
		t.Fatal(err)
	}
	first, second := fixture(1, "pool-created"), fixture(2, "sync")
	if _, err := store.AppendBatch([]Event{first, second}); err != nil {
		t.Fatal(err)
	}
	poller, err := NewEVMPoller(store, rewindProcessConfig(dir))
	if err != nil {
		t.Fatal(err)
	}
	poller.cursor.NextBlock, poller.cursor.LastBlockHash = 103, second.BlockHash
	poller.cursor.Pools = []poolIdentity{{Address: first.Pool, Token0: first.Token0, Token1: first.Token1, CreatedBlock: first.BlockNumber}}
	poller.cursor.PendingRewind = &rewindIntent{From: 102, AnchorHash: first.BlockHash}
	if err := poller.persistCursor(); err != nil {
		t.Fatal(err)
	}
	if stage == "after-store" {
		if err := store.Rewind(102); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := fmt.Fprintln(os.Stdout, "REWIND_READY"); err != nil {
		t.Fatal(err)
	}
	var b [1]byte
	_, _ = os.Stdin.Read(b[:]) // Parent holds the pipe until it terminates this process.
}

func TestPendingRewindSurvivesChildTermination(t *testing.T) {
	for _, stage := range []string{"after-intent", "after-store"} {
		t.Run(stage, func(t *testing.T) {
			dir := t.TempDir()
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestEVMRewindCrashHelper$")
			cmd.Env = append(os.Environ(), "YNX_DEX_TEST_REWIND_DIR="+dir, "YNX_DEX_TEST_REWIND_STAGE="+stage)
			stdout, err := cmd.StdoutPipe()
			if err != nil {
				t.Fatal(err)
			}
			stdin, err := cmd.StdinPipe()
			if err != nil {
				t.Fatal(err)
			}
			defer stdin.Close()
			var stderr bytes.Buffer
			cmd.Stderr = &stderr
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			line, err := bufio.NewReader(stdout).ReadString('\n')
			if err != nil || line != "REWIND_READY\n" {
				_ = cmd.Process.Kill()
				_ = cmd.Wait()
				t.Fatalf("child did not reach selected boundary: %q %v %s", line, err, stderr.String())
			}
			if err := cmd.Process.Kill(); err != nil {
				t.Fatal(err)
			}
			if err := cmd.Wait(); err == nil {
				t.Fatal("child unexpectedly exited normally")
			}
			store, err := OpenStore(filepath.Join(dir, "state.json"), testSecret)
			if err != nil {
				t.Fatal(err)
			}
			poller, err := NewEVMPoller(store, rewindProcessConfig(dir))
			if err != nil {
				t.Fatal(err)
			}
			if len(store.Events()) != 1 || poller.cursor.NextBlock != 102 || poller.cursor.PendingRewind != nil {
				t.Fatalf("wrong recovered state: %#v %#v", poller.cursor, store.Events())
			}
		})
	}
}

func TestInvalidPendingRewindDoesNotRemoveEvents(t *testing.T) {
	validHash := "0x" + strings.Repeat("a", 64)
	for _, tc := range []struct {
		name   string
		intent rewindIntent
	}{
		{"before start", rewindIntent{From: 99}},
		{"at cursor", rewindIntent{From: 103, AnchorHash: validHash}},
		{"missing anchor", rewindIntent{From: 102}},
		{"unexpected start anchor", rewindIntent{From: 100, AnchorHash: validHash}},
		{"anchor not in store", rewindIntent{From: 102, AnchorHash: validHash}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, "state.json")
			store, err := OpenStore(path, testSecret)
			if err != nil {
				t.Fatal(err)
			}
			first, second := fixture(1, "pool-created"), fixture(2, "sync")
			if _, err := store.AppendBatch([]Event{first, second}); err != nil {
				t.Fatal(err)
			}
			poller, err := NewEVMPoller(store, rewindProcessConfig(dir))
			if err != nil {
				t.Fatal(err)
			}
			poller.cursor.NextBlock, poller.cursor.LastBlockHash = 103, second.BlockHash
			poller.cursor.PendingRewind = &tc.intent
			if err := poller.persistCursor(); err != nil {
				t.Fatal(err)
			}
			if _, err := NewEVMPoller(store, rewindProcessConfig(dir)); err == nil {
				t.Fatal("invalid rewind accepted")
			}
			reopened, err := OpenStore(path, testSecret)
			if err != nil || len(reopened.Events()) != 2 {
				t.Fatalf("invalid rewind modified events: %v", err)
			}
		})
	}
}
