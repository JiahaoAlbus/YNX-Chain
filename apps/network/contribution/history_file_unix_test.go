//go:build unix

package contribution

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/unix"
)

func TestResourceHistorySnapshotRejectsReplacedFile(t *testing.T) {
	for _, kind := range []string{"regular", "symlink", "fifo"} {
		t.Run(kind, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "history.json")
			body := []byte("original snapshot")
			if err := os.WriteFile(path, body, 0600); err != nil {
				t.Fatal(err)
			}
			original, err := os.Lstat(path)
			if err != nil {
				t.Fatal(err)
			}
			if got, err := readHistorySnapshot(path, original); err != nil || !bytes.Equal(got, body) {
				t.Fatalf("original read = %q, %v", got, err)
			}
			retained := path + ".retained"
			if err := os.Rename(path, retained); err != nil {
				t.Fatal(err)
			}
			switch kind {
			case "regular":
				err = os.WriteFile(path, body, 0600)
			case "symlink":
				err = os.Symlink(retained, path)
			case "fifo":
				err = unix.Mkfifo(path, 0600)
			}
			if err != nil {
				t.Fatal(err)
			}
			if got, err := readHistorySnapshot(path, original); err == nil || got != nil {
				t.Fatalf("replacement accepted: %q, %v", got, err)
			}
			if got, err := os.ReadFile(retained); err != nil || !bytes.Equal(got, body) {
				t.Fatalf("retained original changed: %q, %v", got, err)
			}
		})
	}
}

func TestResourceHistorySnapshotRejectsUnsafePathAndKeepsOriginal(t *testing.T) {
	ctx := context.Background()
	f := newHistoryPublicFixture(t)
	original := f.add(t, "PUBLIC-history-file", true)
	if original.Receipt == nil {
		t.Fatal("controlled fixture has no receipt")
	}
	before, err := os.ReadFile(f.path)
	if err != nil {
		t.Fatal(err)
	}
	retained := f.path + ".original"
	if err := os.Rename(f.path, retained); err != nil {
		t.Fatal(err)
	}
	// Restore the owned original before the runner's normal cleanup even if
	// an assertion fails. The test intentionally keeps its volatile inputs
	// separate from the runner's durable journal.
	defer func() {
		_ = os.Remove(f.path)
		if err := os.Rename(retained, f.path); err != nil {
			t.Error(err)
		}
	}()
	assertUnavailable := func() {
		t.Helper()
		page, err := f.runner.ListHistory(ctx, "", 1)
		if !errors.Is(err, ErrHistoryUnavailable) || len(page.Entries) != 0 || page.NextCursor != "" {
			t.Fatalf("unsafe ListHistory = %+v, %v", page, err)
		}
		got, found, err := f.runner.GetHistory(ctx, original.Work.Job)
		if !errors.Is(err, ErrHistoryUnavailable) || found || got.ID != "" {
			t.Fatalf("unsafe GetHistory = %+v, %v, %v", got, found, err)
		}
	}
	assertUnavailable()
	if err := os.Symlink(retained, f.path); err != nil {
		t.Fatal(err)
	}
	assertUnavailable()
	if err := os.Remove(f.path); err != nil {
		t.Fatal(err)
	}
	if err := unix.Mkfifo(f.path, 0600); err != nil {
		t.Fatal(err)
	}
	assertUnavailable()
	if err := os.Remove(f.path); err != nil {
		t.Fatal(err)
	}
	large, err := os.OpenFile(f.path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		t.Fatal(err)
	}
	truncateErr := large.Truncate(maxResourceHistoryJournalBytes + 1)
	closeErr := large.Close()
	if truncateErr != nil || closeErr != nil {
		t.Fatal(truncateErr, closeErr)
	}
	assertUnavailable()
	if err := os.Remove(f.path); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(retained, f.path); err != nil {
		t.Fatal(err)
	}
	page, err := f.runner.ListHistory(ctx, "", 1)
	if err != nil || len(page.Entries) != 1 || page.Entries[0].ID != original.Work.Job {
		t.Fatalf("restored ListHistory = %+v, %v", page, err)
	}
	got, found, err := f.runner.GetHistory(ctx, original.Work.Job)
	if err != nil || !found || got.Receipt == nil || got.Receipt.ID != original.Receipt.ID {
		t.Fatalf("restored GetHistory = %+v, %v, %v", got, found, err)
	}
	if raw, err := os.ReadFile(retained); err != nil || !bytes.Equal(raw, before) {
		t.Fatalf("read changed original journal: %v", err)
	}
}
