package cloud

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
)

func TestP04LegacyUnmarkedStateAmbiguity(t *testing.T) {
	t.Run("other original journal blocks default initialization", func(t *testing.T) {
		root := t.TempDir()
		producer := filepath.Join(root, "producer", "custom.json")
		s, err := New(Config{StatePath: producer})
		if err != nil {
			t.Fatal(err)
		}
		if err = s.Close(); err != nil {
			t.Fatal(err)
		}
		state, err := os.ReadFile(producer)
		if err != nil {
			t.Fatal(err)
		}
		var originalState struct {
			Integrity string `json:"integrityHash"`
		}
		if err = json.Unmarshal(state, &originalState); err != nil {
			t.Fatal(err)
		}
		before, err := json.Marshal(map[string]any{"version": 1, "state": "pending", "action": "PUBLIC.legacy", "previous": originalState.Integrity, "integrity": strings.Repeat("a", 64)})
		if err != nil {
			t.Fatal(err)
		}
		dir := filepath.Join(root, "legacy")
		if err = os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
		original := filepath.Join(dir, "custom.json")
		if err = os.WriteFile(original, state, 0600); err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(original+".object-commit", before, 0600); err != nil {
			t.Fatal(err)
		}
		if s, err = New(Config{StatePath: filepath.Join(dir, "state.json")}); err == nil {
			_ = s.Close()
			t.Fatal("initialized default beside other original")
		}
		if _, err = os.Lstat(filepath.Join(dir, "state.json")); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("default created: %v", err)
		}
		if _, err = os.Lstat(filepath.Join(root, ".legacy.ynx-cloud-owner.writer.lock")); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("read-only refusal created sidecar: %v", err)
		}
		if after, err := os.ReadFile(original + ".object-commit"); err != nil || !bytes.Equal(before, after) {
			t.Fatalf("journal changed: %v", err)
		}
		if got, err := ObserveOriginalPendingCommit(original); err != nil || got.Outcome != "NOT_APPLIED" {
			t.Fatalf("original observation: %#v %v", got, err)
		}
	})
	t.Run("second verified snapshot blocks selection", func(t *testing.T) {
		dir := filepath.Join(t.TempDir(), "data")
		state := filepath.Join(dir, "state.json")
		s, err := New(Config{StatePath: state})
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
		if err = os.WriteFile(filepath.Join(dir, "other.json"), original, 0600); err != nil {
			t.Fatal(err)
		}
		if s, err = New(Config{StatePath: state}); err == nil {
			_ = s.Close()
			t.Fatal("accepted two original state candidates")
		}
		if after, err := os.ReadFile(state); err != nil || !bytes.Equal(original, after) {
			t.Fatalf("state changed: %v", err)
		}
	})
	t.Run("state file without JSON extension remains ambiguous", func(t *testing.T) {
		root := t.TempDir()
		producer := filepath.Join(root, "producer", "state.json")
		s, err := New(Config{StatePath: producer})
		if err != nil {
			t.Fatal(err)
		}
		if err = s.Close(); err != nil {
			t.Fatal(err)
		}
		raw, err := os.ReadFile(producer)
		if err != nil {
			t.Fatal(err)
		}
		dir := filepath.Join(root, "legacy")
		if err = os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(dir, "original.db"), raw, 0600); err != nil {
			t.Fatal(err)
		}
		if s, err = New(Config{StatePath: filepath.Join(dir, "state.json")}); !errors.Is(err, ErrOriginalStateAmbiguous) {
			if s != nil {
				_ = s.Close()
			}
			t.Fatalf("unmarked original accepted: %v", err)
		}
	})
	t.Run("ordinary metadata is not a state candidate", func(t *testing.T) {
		dir := filepath.Join(t.TempDir(), "data")
		path := filepath.Join(dir, "state.json")
		s, err := New(Config{StatePath: path})
		if err != nil {
			t.Fatal(err)
		}
		if err = s.Close(); err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(filepath.Join(dir, "telemetry.json"), []byte(`{"schemaVersion":1,"events":[]}`), 0600); err != nil {
			t.Fatal(err)
		}
		s, err = New(Config{StatePath: path})
		if err != nil {
			t.Fatal(err)
		}
		if err = s.Close(); err != nil {
			t.Fatal(err)
		}
	})
	t.Run("damaged state shaped JSON remains unknown", func(t *testing.T) {
		dir := filepath.Join(t.TempDir(), "data")
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "other.json"), []byte(`{"schemaVersion":2,"integrityHash":`), 0600); err != nil {
			t.Fatal(err)
		}
		if s, err := New(Config{StatePath: filepath.Join(dir, "state.json")}); !errors.Is(err, ErrOriginalStateAmbiguous) {
			if s != nil {
				_ = s.Close()
			}
			t.Fatalf("damaged candidate accepted: %v", err)
		}
	})
	t.Run("missing selected state with unclassified file stays unknown", func(t *testing.T) {
		dir := filepath.Join(t.TempDir(), "data")
		if err := os.Mkdir(dir, 0700); err != nil {
			t.Fatal(err)
		}
		original := filepath.Join(dir, "damaged.bin")
		before := []byte("PUBLIC unclassified remnants")
		if err := os.WriteFile(original, before, 0600); err != nil {
			t.Fatal(err)
		}
		if s, err := New(Config{StatePath: filepath.Join(dir, "state.json")}); !errors.Is(err, ErrOriginalStateAmbiguous) {
			if s != nil {
				_ = s.Close()
			}
			t.Fatalf("unknown remnants accepted: %v", err)
		}
		if got, err := os.ReadFile(original); err != nil || !bytes.Equal(got, before) {
			t.Fatalf("remnants changed: %v", err)
		}
	})
	t.Run("special file does not block or become a state", func(t *testing.T) {
		dir := filepath.Join(t.TempDir(), "data")
		path := filepath.Join(dir, "state.json")
		s, err := New(Config{StatePath: path})
		if err != nil {
			t.Fatal(err)
		}
		if err = s.Close(); err != nil {
			t.Fatal(err)
		}
		before, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if err = unix.Mkfifo(filepath.Join(dir, "unknown"), 0600); err != nil {
			t.Fatal(err)
		}
		if s, err = New(Config{StatePath: path}); !errors.Is(err, ErrOriginalStateAmbiguous) {
			if s != nil {
				_ = s.Close()
			}
			t.Fatalf("special file accepted: %v", err)
		}
		if after, err := os.ReadFile(path); err != nil || !bytes.Equal(before, after) {
			t.Fatalf("state changed: %v", err)
		}
	})
}
