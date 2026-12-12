package cloud

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestP04UsageSettlementOriginalCommitUnknown(t *testing.T) {
	s := p04Service(t)
	_ = p04File(t, s, p04Owner)
	if _, err := s.Usage(p04Owner, "cloud"); err != nil {
		t.Fatalf("normal settlement: %v", err)
	}
	s.cfg.stateDirectorySync = func(string) error { return errors.New("PUBLIC settlement sync failure") }
	if _, err := s.Usage(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("lost publication must be UNKNOWN: %v", err)
	}
	if _, err := s.Usage(p04Owner, "cloud"); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("settlement bypassed original fence: %v", err)
	}
	legacy := filepath.Join(filepath.Dir(s.cfg.StatePath), "legacy-unknown.json")
	if err := RollbackStateToV1(s.cfg.StatePath, legacy); !errors.Is(err, errCloudStateWriterBusy) {
		t.Fatalf("live owner did not block rollback: %v", err)
	}
	cfg := s.cfg
	cfg.stateDirectorySync = nil
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	if err := RollbackStateToV1(cfg.StatePath, legacy); !errors.Is(err, errObjectCommitUnknown) {
		t.Fatalf("cold pending journal accepted for rollback: %v", err)
	}
	if _, err := os.Lstat(legacy); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("rollback wrote unknown snapshot: %v", err)
	}
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	observed, err := s.ReconcileObjectCommit(context.Background())
	if err != nil || observed.Action != "usage.settle" || observed.Outcome != "COMMITTED" {
		t.Fatalf("original settlement observation: %+v %v", observed, err)
	}
	if _, err := s.Usage(p04Owner, "cloud"); err != nil {
		t.Fatalf("settlement after reconciliation: %v", err)
	}
}
