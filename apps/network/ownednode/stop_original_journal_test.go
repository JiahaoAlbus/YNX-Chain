//go:build darwin || linux

package ownednode

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/JiahaoAlbus/YNX-Chain/apps/network/localipc"
)

func TestOriginalStopJournalPreservesOriginal(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cfg := Config{Directory: filepath.Join(root, DirectoryName), IsolatedFixture: true}
	m, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	id := "n_" + strings.Repeat("a", 32)
	run := strings.Repeat("b", 48)
	rec, err := originalStopRecordFor(id, Intent{ManagerID: strings.Repeat("c", 48), NodeID: NodeID, Action: "stop", ArtifactSHA256: strings.Repeat("d", 64), Generation: 1}, run)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(rec)
	if err != nil {
		t.Fatal(err)
	}
	m.mu.Lock()
	err = m.createOriginalStopLocked(id, raw)
	m.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(filepath.Join(cfg.Directory, "stop-original-"+id+".json"))
	if err != nil {
		t.Fatal(err)
	}
	m.mu.Lock()
	got, readErr := m.originalStopReadLocked(id)
	againErr := m.createOriginalStopLocked(id, raw)
	m.mu.Unlock()
	if readErr != nil || got != rec || againErr == nil {
		t.Fatalf("read=%v duplicate=%v", readErr, againErr)
	}
	after, err := os.ReadFile(filepath.Join(cfg.Directory, "stop-original-"+id+".json"))
	if err != nil || string(before) != string(after) {
		t.Fatal("original overwritten")
	}
	if originalStopRecoveryQualified() {
		t.Fatal("unqualified recovery enabled")
	}
	if err = m.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	m, err = New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close(context.Background())
	m.mu.Lock()
	got, readErr = m.originalStopReadLocked(id)
	m.mu.Unlock()
	if readErr != nil || got != rec || got.State != "UNKNOWN" {
		t.Fatal("cold original lost or invented", readErr)
	}
}

func TestOriginalStopJournalRejectsUnsafeInputs(t *testing.T) {
	for _, id := range []string{"", "../foreign", "n_short", "n_" + strings.Repeat("A", 32)} {
		if _, err := originalStopRecordFor(id, Intent{}, strings.Repeat("b", 48)); err == nil {
			t.Fatal("invalid ID accepted")
		}
	}
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	m, err := New(Config{Directory: filepath.Join(root, DirectoryName), IsolatedFixture: true})
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close(context.Background())
	id := "n_" + strings.Repeat("e", 32)
	target := filepath.Join(root, "foreign")
	if err = os.WriteFile(target, []byte("preserve"), 0600); err != nil {
		t.Fatal(err)
	}
	if err = os.Symlink(target, filepath.Join(m.directory, "stop-original-"+id+".json")); err != nil {
		t.Fatal(err)
	}
	m.mu.Lock()
	_, err = m.originalStopReadLocked(id)
	m.mu.Unlock()
	if err == nil || errors.Is(err, os.ErrNotExist) {
		t.Fatal("symlink accepted or hidden")
	}
	got, err := os.ReadFile(target)
	if err != nil || string(got) != "preserve" {
		t.Fatal("foreign data modified")
	}
}

func TestOriginalStopUnavailableDoesNotTouchManager(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	m, err := New(Config{Directory: filepath.Join(root, DirectoryName), IsolatedFixture: true})
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close(context.Background())
	before, err := os.ReadDir(m.directory)
	if err != nil {
		t.Fatal(err)
	}
	err = m.stopOriginal(context.Background(), localipc.Peer{}, "n_"+strings.Repeat("a", 32), Intent{}, strings.Repeat("b", 48), nil)
	if !errors.Is(err, errStopOriginalClosed) {
		t.Fatalf("unqualified stop: %v", err)
	}
	m.mu.Lock()
	_, err = m.originalStopLookupLocked("n_" + strings.Repeat("a", 32))
	m.mu.Unlock()
	if !errors.Is(err, errStopOriginalClosed) {
		t.Fatalf("unqualified lookup: %v", err)
	}
	after, err := os.ReadDir(m.directory)
	if err != nil || len(before) != len(after) {
		t.Fatal("closed path touched manager")
	}
}

func TestOriginalStopRunConflictAndPendingFailClosed(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	m, err := New(Config{Directory: filepath.Join(root, DirectoryName), IsolatedFixture: true})
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close(context.Background())
	id1 := "n_" + strings.Repeat("1", 32)
	id2 := "n_" + strings.Repeat("2", 32)
	run := strings.Repeat("a", 48)
	record, err := originalStopRecordFor(id1, Intent{ManagerID: m.state.ManagerID, NodeID: NodeID, Action: "stop", ArtifactSHA256: strings.Repeat("d", 64), Generation: 1}, run)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(record)
	if err != nil {
		t.Fatal(err)
	}
	m.mu.Lock()
	err = m.createOriginalStopLocked(id1, raw)
	m.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	m.mu.Lock()
	sameErr := m.originalStopRunAvailableLocked(id2, run)
	otherErr := m.originalStopRunAvailableLocked(id2, strings.Repeat("b", 48))
	m.mu.Unlock()
	if !errors.Is(sameErr, errStopOriginalConflict) || otherErr != nil {
		t.Fatalf("same=%v other=%v", sameErr, otherErr)
	}
	pending := filepath.Join(m.directory, ".stop-original-"+id2+".pending")
	if err = os.WriteFile(pending, []byte("uncertain"), 0600); err != nil {
		t.Fatal(err)
	}
	m.mu.Lock()
	err = m.originalStopRunAvailableLocked(id2, strings.Repeat("b", 48))
	m.mu.Unlock()
	if !errors.Is(err, ErrReconcile) {
		t.Fatalf("partial stage not fenced: %v", err)
	}
	got, err := os.ReadFile(pending)
	if err != nil || string(got) != "uncertain" {
		t.Fatal("partial stage was altered")
	}
}
