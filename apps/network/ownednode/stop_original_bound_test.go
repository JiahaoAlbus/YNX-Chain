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

func TestBoundOriginalStopUnavailableWithoutQualification(t *testing.T) {
	if originalStopRecoveryQualified() {
		t.Skip("qualification overlay is a controlled fixture only")
	}
	var m *Manager
	if _, err := m.OriginalStopLookupBound(localipc.Peer{}, "n_"+strings.Repeat("a", 32), strings.Repeat("b", 64)); !errors.Is(err, errStopOriginalClosed) {
		t.Fatalf("closed live query: %v", err)
	}
	if _, err := OriginalStopColdLookupBound(localipc.Peer{}, "/not-read", "n_"+strings.Repeat("a", 32), strings.Repeat("b", 64)); !errors.Is(err, errStopOriginalClosed) {
		t.Fatalf("closed cold query: %v", err)
	}
}

// The true gate is supplied ONLY by a test overlay. It never qualifies a build.
func TestBoundOriginalStopFixtureExactAndMismatch(t *testing.T) {
	if !originalStopRecoveryQualified() {
		t.Skip("controlled qualification overlay required")
	}
	peer := startLifecyclePeer(t)
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, DirectoryName)
	m, err := New(Config{Directory: dir, IsolatedFixture: true})
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close(context.Background())
	id := "n_" + strings.Repeat("a", 32)
	run := strings.Repeat("b", 48)
	intent := Intent{ManagerID: m.state.ManagerID, NodeID: NodeID, Action: "stop", ArtifactSHA256: strings.Repeat("d", 64), Generation: 1}
	original, err := originalStopRecordFor(id, intent, run)
	if err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal(original)
	if err != nil {
		t.Fatal(err)
	}
	m.mu.Lock()
	err = m.createOriginalStopLocked(id, raw)
	m.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(filepath.Join(dir, "stop-original-"+id+".json"))
	if err != nil {
		t.Fatal(err)
	}
	got, err := m.OriginalStopLookupBound(peer, id, original.IntentDigest)
	if err != nil || got.OperationID != id || got.BindingSHA256 != original.IntentDigest || got.State != "UNKNOWN" {
		t.Fatalf("exact original: %+v %v", got, err)
	}
	wrong := strings.Repeat("0", 64)
	if wrong == original.IntentDigest {
		t.Fatal("fixture binding collision")
	}
	if got, err = m.OriginalStopLookupBound(peer, id, wrong); !errors.Is(err, ErrReconcile) || got != (OriginalStopBoundResult{}) {
		t.Fatalf("foreign binding: %+v %v", got, err)
	}
	if got, err = m.OriginalStopLookupBound(peer, "n_"+strings.Repeat("e", 32), original.IntentDigest); err == nil || got != (OriginalStopBoundResult{}) {
		t.Fatalf("foreign id: %+v %v", got, err)
	}
	foreignReceipt := originalStopReceipt{Version: stopOriginalReceiptVersion, OperationID: id, RunID: run, IntentDigest: wrong, State: "COMPLETED", Wait: "ORIGINAL_CHILD_WAIT_OBSERVED"}
	foreignRaw, e := json.Marshal(foreignReceipt)
	if e != nil {
		t.Fatal(e)
	}
	receiptPath := filepath.Join(dir, "stop-receipt-"+id+".json")
	if e = os.WriteFile(receiptPath, foreignRaw, 0600); e != nil {
		t.Fatal(e)
	}
	if got, e = m.OriginalStopLookupBound(peer, id, original.IntentDigest); e == nil || got != (OriginalStopBoundResult{}) {
		t.Fatalf("foreign same-ID receipt accepted: %+v %v", got, e)
	}
	preserved, e := os.ReadFile(receiptPath)
	if e != nil || string(preserved) != string(foreignRaw) {
		t.Fatal("foreign original receipt changed")
	}
	after, err := os.ReadFile(filepath.Join(dir, "stop-original-"+id+".json"))
	if err != nil || string(before) != string(after) {
		t.Fatal("read-only lookup changed original")
	}
}
