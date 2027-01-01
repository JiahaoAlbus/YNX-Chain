//go:build ide_review_intake && ide_installer_review && ide_publisher_review && ide_ledger_custodian

package developerauthority

import (
	"context"
	"errors"
	"os"
	"testing"
	"time"
)

func testDecisionFile(t *testing.T, raw string) OriginalVerifierFile {
	t.Helper()
	dir := os.Getenv("YNX_REVIEW_QA_DIR")
	if !originalVerifierPath(dir) {
		t.Fatal("private QA directory required")
	}
	f, e := os.CreateTemp(dir, "PUBLIC-decision-")
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { os.Remove(f.Name()) })
	_, e = f.WriteString(raw)
	if cerr := f.Close(); e != nil || cerr != nil {
		t.Fatal(e, cerr)
	}
	return OriginalVerifierFile{Path: f.Name(), Bytes: int64(len(raw)), SHA256: hash([]byte(raw))}
}

func TestHeldDecisions(t *testing.T) {
	for _, mode := range []string{"publisher", "pair", "replaced", "changed", "second-missing", "pin-mismatch", "duplicate", "cancel", "cold-observe"} {
		t.Run(mode, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			var h heldDecisions
			var result error
			defer h.release(&result)
			desk := &reviewDesk{}
			a, b := testDecisionFile(t, "PUBLIC-first"), testDecisionFile(t, "PUBLIC-other")
			pins := []OriginalVerifierFile{a, b}
			switch mode {
			case "publisher":
				pins = pins[:1]
			case "duplicate":
				pins[1] = a
			case "second-missing":
				if e := os.Remove(b.Path); e != nil {
					t.Fatal(e)
				}
			case "pin-mismatch":
				pins[1].SHA256 = hash([]byte("different"))
			}
			err := h.acquire(ctx, desk, pins...)
			switch mode {
			case "duplicate", "second-missing", "pin-mismatch":
				if err == nil {
					t.Fatal("accepted invalid selection")
				}
			default:
				if err != nil || h.raw[0] != "PUBLIC-first" || len(pins) == 2 && h.raw[1] != "PUBLIC-other" {
					t.Fatal("acquire", err)
				}
				switch mode {
				case "cancel":
					cancel()
				case "replaced":
					replacement := testDecisionFile(t, h.raw[1])
					if e := os.Rename(replacement.Path, b.Path); e != nil {
						t.Fatal(e)
					}
				case "changed":
					if e := os.WriteFile(a.Path, []byte("PUBLIC-other"), 0600); e != nil {
						t.Fatal(e)
					}
				}
				wantFailure := mode == "cancel" || mode == "replaced" || mode == "changed"
				if e := h.current(ctx); (e != nil) != wantFailure {
					t.Fatal("unexpected current", e)
				}
			}
			files := h.files
			h.release(&result)
			if result != nil || h.raw != [2]string{} {
				t.Fatal("release", result)
			}
			for _, f := range files {
				if _, e := f.file.Stat(); !errors.Is(e, os.ErrClosed) {
					t.Fatal("retained descriptor", e)
				}
			}
			if e := h.acquire(ctx, desk, pins...); !errors.Is(e, ErrUnknown) {
				t.Fatal("reused lease", e)
			}
			if mode == "cold-observe" {
				if e := h.acquire(ctx, &reviewDesk{observeOnly: true}, pins...); e != nil {
					t.Fatal(e)
				}
			}
		})
	}
}
