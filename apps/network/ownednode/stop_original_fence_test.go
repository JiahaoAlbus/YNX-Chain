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
)

func TestOriginalFenceColdReadPreservesPreimage(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, DirectoryName)
	m, err := New(Config{Directory: dir, IsolatedFixture: true})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = readOriginalFence(dir); err == nil {
		t.Fatal("live owner was not locked out")
	}
	old := append([]byte(nil), m.stateRaw...)
	before := m.state
	if err = m.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	fence := originalStopFence{Version: originalFenceVersion, OperationID: "n_" + strings.Repeat("a", 32), BindingSHA256: strings.Repeat("b", 64), PreimageSHA256: originalFenceSHA(old)}
	fenceBytes, err := json.Marshal(fence)
	if err != nil {
		t.Fatal(err)
	}
	before.StopOriginalFence = fenceBytes
	encoded, err := json.Marshal(before)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, originalFencePreimage), old, 0600); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, stateName), encoded, 0600); err != nil {
		t.Fatal(err)
	}
	got, err := readOriginalFence(dir)
	if err != nil || got.State != "UNKNOWN" || got.OperationID != fence.OperationID {
		t.Fatalf("cold read %+v %v", got, err)
	}
	after, err := os.ReadFile(filepath.Join(dir, originalFencePreimage))
	if err != nil || string(after) != string(old) {
		t.Fatal("original bytes changed")
	}
	if err = os.WriteFile(filepath.Join(dir, originalFencePreimage), []byte("bad"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = readOriginalFence(dir); !errors.Is(err, ErrUnsafePath) {
		t.Fatalf("corrupt preimage accepted: %v", err)
	}
	if originalStopRecoveryQualified() {
		t.Fatal("unqualified fence enabled")
	}
}

func TestOriginalFenceSaveAndColdOpenFailClosed(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, DirectoryName)
	cfg := Config{Directory: dir, IsolatedFixture: true}
	m, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	old := append([]byte(nil), m.stateRaw...)
	if err = os.WriteFile(filepath.Join(dir, originalFencePreimage), old, 0600); err != nil {
		t.Fatal(err)
	}
	fence := originalStopFence{Version: originalFenceVersion, OperationID: "n_" + strings.Repeat("d", 32), BindingSHA256: strings.Repeat("e", 64), PreimageSHA256: originalFenceSHA(old)}
	encoded, err := json.Marshal(fence)
	if err != nil {
		t.Fatal(err)
	}
	m.mu.Lock()
	m.state.StopOriginalFence = encoded
	err = m.save()
	if err == nil {
		m.state.Generation++
		err = m.save()
	}
	m.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if err = m.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, stateName)
	before, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if reopened, e := New(cfg); !errors.Is(e, ErrReconcile) || reopened != nil {
		t.Fatalf("cold fenced manager opened: %v", e)
	}
	after, err := os.ReadFile(path)
	if err != nil || string(after) != string(before) {
		t.Fatal("cold open altered fenced journal")
	}
	got, err := readOriginalFence(dir)
	if err != nil || got.State != "UNKNOWN" || got.OperationID != fence.OperationID {
		t.Fatalf("fenced read %+v: %v", got, err)
	}
}

func TestOriginalFenceMissingPreimageNeverRepairs(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, DirectoryName)
	m, err := New(Config{Directory: dir, IsolatedFixture: true})
	if err != nil {
		t.Fatal(err)
	}
	old := append([]byte(nil), m.stateRaw...)
	before := m.state
	if err = m.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	fence := originalStopFence{Version: originalFenceVersion, OperationID: "n_" + strings.Repeat("a", 32), BindingSHA256: strings.Repeat("b", 64), PreimageSHA256: originalFenceSHA(old)}
	encoded, err := json.Marshal(fence)
	if err != nil {
		t.Fatal(err)
	}
	before.StopOriginalFence = encoded
	fenced, err := json.Marshal(before)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(dir, stateName), fenced, 0600); err != nil {
		t.Fatal(err)
	}
	partial := filepath.Join(dir, originalFencePreimagePending)
	if err = os.WriteFile(partial, old[:len(old)/2], 0600); err != nil {
		t.Fatal(err)
	}
	beforePartial, err := os.ReadFile(partial)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = readOriginalFence(dir); err == nil {
		t.Fatal("partial preimage accepted")
	}
	afterPartial, err := os.ReadFile(partial)
	if err != nil || string(afterPartial) != string(beforePartial) {
		t.Fatal("partial preimage modified")
	}
	afterJournal, err := os.ReadFile(filepath.Join(dir, stateName))
	if err != nil || string(afterJournal) != string(fenced) {
		t.Fatal("fenced journal modified")
	}
}

func TestOriginalFenceColdReceiptMustBindOriginal(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, DirectoryName)
	m, err := New(Config{Directory: dir, IsolatedFixture: true})
	if err != nil {
		t.Fatal(err)
	}
	before := m.state
	if err = m.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	// PUBLIC synthetic parser fixture: no process, approval, or node operation.
	run := strings.Repeat("a", 48)
	id := "n_" + strings.Repeat("b", 32)
	hash := strings.Repeat("c", 64)
	before.RunID = run
	before.ArtifactSHA256 = hash
	before.Stage = "running"
	before.Generation = 10
	old, err := json.Marshal(before)
	if err != nil {
		t.Fatal(err)
	}
	intent := Intent{ManagerID: before.ManagerID, NodeID: NodeID, Action: "stop", ArtifactSHA256: hash, Generation: 10}
	original, err := originalStopRecordFor(id, intent, run)
	if err != nil {
		t.Fatal(err)
	}
	fence := originalStopFence{Version: originalFenceVersion, OperationID: id, BindingSHA256: original.IntentDigest, PreimageSHA256: originalFenceSHA(old)}
	fenceRaw, err := json.Marshal(fence)
	if err != nil {
		t.Fatal(err)
	}
	now := before
	now.StopOriginalFence = fenceRaw
	now.Stage = "stopped"
	now.Generation = 12
	current, err := json.Marshal(now)
	if err != nil {
		t.Fatal(err)
	}
	record, err := json.Marshal(original)
	if err != nil {
		t.Fatal(err)
	}
	for name, data := range map[string][]byte{stateName: current, originalFencePreimage: old, "stop-original-" + id + ".json": record} {
		if err = os.WriteFile(filepath.Join(dir, name), data, 0600); err != nil {
			t.Fatal(err)
		}
	}
	got, err := readOriginalFence(dir)
	if err != nil || got.State != "UNKNOWN" {
		t.Fatalf("missing receipt must be unknown: %+v %v", got, err)
	}
	var boundPeer = startLifecyclePeer(t)
	if originalStopRecoveryQualified() {
		bound, e := OriginalStopColdLookupBound(boundPeer, dir, id, original.IntentDigest)
		if e != nil || bound.State != "UNKNOWN" || bound.OperationID != id || bound.BindingSHA256 != original.IntentDigest {
			t.Fatalf("cold exact original: %+v %v", bound, e)
		}
		if _, e = OriginalStopColdLookupBound(boundPeer, dir, id, strings.Repeat("0", 64)); !errors.Is(e, ErrReconcile) {
			t.Fatalf("foreign binding accepted: %v", e)
		}
		if _, e = OriginalStopColdLookupBound(boundPeer, dir, "n_"+strings.Repeat("d", 32), original.IntentDigest); !errors.Is(e, ErrReconcile) {
			t.Fatalf("foreign id accepted: %v", e)
		}
	}
	receipt := originalStopReceipt{Version: stopOriginalReceiptVersion, OperationID: id, RunID: run, IntentDigest: original.IntentDigest, State: "COMPLETED", Wait: "ORIGINAL_CHILD_WAIT_OBSERVED"}
	raw, err := json.Marshal(receipt)
	if err != nil {
		t.Fatal(err)
	}
	receiptPath := filepath.Join(dir, "stop-receipt-"+id+".json")
	if err = os.WriteFile(receiptPath, raw, 0600); err != nil {
		t.Fatal(err)
	}
	got, err = readOriginalFence(dir)
	if err != nil || got.State != "COMPLETED" {
		t.Fatalf("bound synthetic receipt not projected: %+v %v", got, err)
	}
	if originalStopRecoveryQualified() {
		bound, e := OriginalStopColdLookupBound(boundPeer, dir, id, original.IntentDigest)
		if e != nil || bound.State != "COMPLETED" || bound.BindingSHA256 != original.IntentDigest {
			t.Fatalf("controlled synthetic receipt binding: %+v %v", bound, e)
		}
	}
	receipt.RunID = strings.Repeat("f", 48)
	bad, err := json.Marshal(receipt)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(receiptPath, bad, 0600); err != nil {
		t.Fatal(err)
	}
	if _, err = readOriginalFence(dir); !errors.Is(err, ErrUnsafePath) {
		t.Fatalf("foreign run receipt accepted: %v", err)
	}
	preserved, err := os.ReadFile(receiptPath)
	if err != nil || string(preserved) != string(bad) {
		t.Fatal("mismatch receipt changed")
	}
}

func TestOriginalFenceCompletedEvidenceRejectsReplacementAndRemoval(t *testing.T) {
	uid := uint32(os.Geteuid())
	for _, name := range []string{"stop-original-n_test.json", "stop-receipt-n_test.json"} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			path := filepath.Join(dir, name)
			raw := []byte(`{"state":"original"}`)
			if err := os.WriteFile(path, raw, 0600); err != nil {
				t.Fatal(err)
			}
			got, info, err := readOwnedFile(path, uid, stopOriginalRecordLimit)
			if err != nil || !originalFenceFileUnchanged(path, uid, got, info) {
				t.Fatal("unchanged evidence rejected", err)
			}
			replacement := filepath.Join(dir, "replacement")
			if err := os.WriteFile(replacement, raw, 0600); err != nil {
				t.Fatal(err)
			}
			if err := os.Rename(replacement, path); err != nil {
				t.Fatal(err)
			}
			if originalFenceFileUnchanged(path, uid, got, info) {
				t.Fatal("replacement accepted")
			}
			got, info, err = readOwnedFile(path, uid, stopOriginalRecordLimit)
			if err != nil {
				t.Fatal(err)
			}
			if err := os.Remove(path); err != nil {
				t.Fatal(err)
			}
			if originalFenceFileUnchanged(path, uid, got, info) {
				t.Fatal("removal accepted")
			}
		})
	}
}
