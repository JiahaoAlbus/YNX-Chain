package cloud

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestP04RollbackRejectsLossOfOriginalOperationsAndShares(t *testing.T) {
	for _, mode := range []string{"original-create", "share", "object-revision", "folder-revision"} {
		t.Run(mode, func(t *testing.T) {
			s := p04Service(t)
			if mode == "original-create" {
				if _, err := s.CreateObjectOnce(context.Background(), p04Owner, "PUBLIC_original_rollback_001", CreateObjectRequest{Kind: KindFile, Name: "public", Content: []byte("PUBLIC")}); err != nil {
					t.Fatal(err)
				}
			} else if mode == "share" {
				obj := p04File(t, s, p04Owner)
				if _, _, err := s.CreateLink(p04Owner, obj.ID, "viewer", time.Now().Add(time.Hour)); err != nil {
					t.Fatal(err)
				}
			} else if mode == "object-revision" {
				obj := p04File(t, s, p04Owner)
				if _, err := s.SetTrash(p04Owner, obj.ID, true); err != nil {
					t.Fatal(err)
				}
				if _, err := s.SetTrash(p04Owner, obj.ID, false); err != nil {
					t.Fatal(err)
				}
			} else {
				if _, err := s.Create(context.Background(), p04Owner, CreateObjectRequest{Kind: KindFolder, Name: "PUBLIC folder"}); err != nil {
					t.Fatal(err)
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
			dst := filepath.Join(filepath.Dir(path), "PUBLIC-rollback.json")
			err = RollbackStateToV1(path, dst)
			if err == nil || !strings.Contains(err.Error(), "legacy schema cannot retain") {
				t.Fatalf("lossy rollback: %v", err)
			}
			if _, err = os.Lstat(dst); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("rollback destination created: %v", err)
			}
			after, err := os.ReadFile(path)
			if err != nil || string(before) != string(after) {
				t.Fatalf("source changed: %v", err)
			}
		})
	}
}

func TestP04RollbackPreservesRepresentableFileRevision(t *testing.T) {
	state := newState()
	obj := Object{ID: "PUBLIC-representable", Kind: KindFile, Version: 1, Revision: 1}
	state.Objects[obj.ID] = obj
	raw, err := marshalLegacyState(1, state)
	if err != nil {
		t.Fatal(err)
	}
	var legacy persistentState
	if err := json.Unmarshal(raw, &legacy); err != nil || objectRevision(legacy.Objects[obj.ID]) != objectRevision(obj) {
		t.Fatalf("representable revision changed: %v", err)
	}
}
