package cloud

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestP04RollbackRejectsLostLifecycleUsageAndErasure(t *testing.T) {
	for _, mode := range []string{"usage", "lifecycle", "erasure"} {
		t.Run(mode, func(t *testing.T) {
			s := p04Service(t)
			if mode == "erasure" {
				if _, err := s.EraseProductData(context.Background(), p04Owner, "cloud"); err != nil {
					t.Fatal(err)
				}
			} else {
				obj := p04File(t, s, p04Owner)
				if mode == "lifecycle" {
					s.cfg.ObjectStore = &lifecycleTestStore{LocalObjectStore: LocalObjectStore{Root: s.cfg.ObjectDir}, fail: true}
					transition, err := s.TransitionStorageClass(context.Background(), p04Owner, "cloud", obj.ID, StorageClassCold)
					if err == nil || transition.Status != "failed" {
						t.Fatalf("transition fixture: status=%q err=%v", transition.Status, err)
					}
				}
			}
			path := s.cfg.StatePath
			before, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			if err = s.Close(); err != nil {
				t.Fatal(err)
			}
			dst := filepath.Join(filepath.Dir(path), "PUBLIC-unsafe-legacy.json")
			err = RollbackStateToV1(path, dst)
			want := map[string]string{"usage": "usage history", "lifecycle": "storage transition evidence", "erasure": "data erasure receipts"}[mode]
			if err == nil || !strings.Contains(err.Error(), want) {
				t.Fatalf("lossy %s rollback: %v", mode, err)
			}
			if _, err = os.Lstat(dst); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("lossy destination published: %v", err)
			}
			after, err := os.ReadFile(path)
			if err != nil || string(before) != string(after) {
				t.Fatalf("source changed: %v", err)
			}
		})
	}
}
