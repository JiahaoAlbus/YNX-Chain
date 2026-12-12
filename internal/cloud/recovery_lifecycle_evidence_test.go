package cloud

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestP04BackupRestoresUsageTransitionAndErasureEvidence(t *testing.T) {
	s := p04Service(t)
	obj := p04File(t, s, p04Owner)
	s.cfg.ObjectStore = &lifecycleTestStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}, fail: true}
	transition, err := s.TransitionStorageClass(context.Background(), p04Owner, "cloud", obj.ID, StorageClassCold)
	if err == nil || transition.Status != "failed" {
		t.Fatalf("PUBLIC transition: status=%q err=%v", transition.Status, err)
	}
	usage, err := s.Usage(p04Owner, "cloud")
	if err != nil || usage.Counters.IngressBytes <= 0 {
		t.Fatalf("original usage: %+v %v", usage.Counters, err)
	}
	receipt, err := s.EraseProductData(context.Background(), p04Other, "cloud")
	if err != nil || receipt.ID == "" {
		t.Fatalf("original receipt: %+v %v", receipt, err)
	}
	source := filepath.Dir(s.cfg.StatePath)
	if err = s.Close(); err != nil {
		t.Fatal(err)
	}
	before, err := os.ReadFile(filepath.Join(source, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	backup, restored := filepath.Join(root, "backup"), filepath.Join(root, "restored")
	if _, err = CreateRecoveryBackup(source, backup, "PUBLIC-local", time.Now()); err != nil {
		t.Fatal(err)
	}
	if _, err = RestoreRecoveryBackup(backup, restored); err != nil {
		t.Fatal(err)
	}
	reopened, err := New(Config{StatePath: filepath.Join(restored, "state.json"), RequireExistingState: true})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = reopened.Close() })
	got, err := reopened.Usage(p04Owner, "cloud")
	if err != nil || got.Counters.IngressBytes != usage.Counters.IngressBytes || got.Counters.ScanBytes != usage.Counters.ScanBytes || !got.Counters.StorageCoverageStarts.Equal(usage.Counters.StorageCoverageStarts) {
		t.Fatalf("restored usage: %+v %v", got.Counters, err)
	}
	transitions, err := reopened.StorageTransitions(p04Owner, "cloud", obj.ID)
	if err != nil || len(transitions) != 1 || transitions[0].ID != transition.ID || transitions[0].Status != "failed" || transitions[0].Attempts != transition.Attempts {
		t.Fatalf("restored original transition: %+v %v", transitions, err)
	}
	receipts, err := reopened.DataErasureReceipts(p04Other, "cloud")
	if err != nil || len(receipts) != 1 || receipts[0].ID != receipt.ID || receipts[0].Status != receipt.Status {
		t.Fatalf("restored receipt: %+v %v", receipts, err)
	}
	_, body, err := reopened.Content(p04Owner, obj.ID, 0)
	if err != nil || len(body) == 0 {
		t.Fatalf("restored content: %v", err)
	}
	after, err := os.ReadFile(filepath.Join(source, "state.json"))
	if err != nil || !bytes.Equal(before, after) {
		t.Fatalf("source changed: %v", err)
	}
}
